#!/usr/bin/env node
'use strict';

// gov — agents-governance 统一 CLI 入口（Node 路由层）。
// 本层只负责命令解析、参数校验与分发；实际逻辑仍由 scripts/internal/ 下的
// shell / Python 脚本承担，以保证与既有 bash 入口 scripts/gov 行为一致。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const release = require('./release');
const agentCatalog = require('./agents');
const uninstall = require('./uninstall');

const REPO_DIR = path.resolve(__dirname, '..');
const SCRIPTS_DIR = path.join(REPO_DIR, 'scripts');
const INTERNAL_DIR = path.join(SCRIPTS_DIR, 'internal');
const KIT_DIR = path.join(REPO_DIR, 'templates', 'project', 'kit', 'scripts', 'governance');

const USAGE = `用法:
  npx gov <command> [args...]

命令:
  install [--mode <personal|team|core>] [--overwrite-all] [--dev] [--skip-skills] [--from <dir>]
                                                从发布包安装（--from 指定目录）
  build [--dev]                                 构建发布包，门禁在构建时执行
  agents [--json]                               列出受支持的 agent 与本机检测结果
  uninstall [--dry-run] [--keep-state] [--yes]  卸载规则、Skills、launcher、PATH 注入与状态
                                                一键分发规则并同步 Skills（默认保护已有修改）
  status [--json] [--allow-unhealthy]           整机状态：版本/规则/Skills/冲突/事务
  version                                      显示安装版本、发布渠道与目标提交
  doctor [--allow-unhealthy]                   整机只读诊断
  repair                                       修复安装（恢复中断事务 / 重建状态）
  rollback                                     整体回滚最近一次部署
  update [--version main|latest|vX.Y.Z] [--mode <mode>] [--check-only]
                                                显式拉取新版、重新部署并清理已退役 Skill（无常驻任务）
  claude [--project <dir>] [--cleanup]          Claude 官方最佳实践：复查历史授权，默认只读
  distribute [--check|--rollback|--list-targets]
                                                分发、校验或回滚本机全局基线
  skills <plan|sync|status|clean|rollback> [...]
                                                管理全局 Skills 清单与事务回退（clean 兼容别名 prune）
  check [all|version|paths|author] [...]        运行治理校验（默认 all = version + paths）
  project init [--target <dir>] [...]           初始化新项目自包含治理骨架
  project sync [--root <dir>] [--check] [...]   同步或校验下游项目 AI-GOVERNANCE.md 快照
  project verify --target <dir> [...]           为现有项目安装或升级验证器
  verify <submit|check-v1|status|logs|cancel|wait|list|doctor> [...]
                                                可移植构建与验证调度（本机单槽 / 远端 CI）
  test                                          运行治理仓全部隔离测试套件
  help | -h | --help                            显示本帮助
  --update / --status / --version 等             对应子命令的别名（如 gov --update）
`;

const USAGE_CHECK = `用法:
  npx gov check                        # 等价于 check all（version + paths）
  npx gov check all                    # 运行版本递增与仓内路径校验
  npx gov check version                # 校验规则变更与 VERSION 递增关系
  npx gov check paths [--installed] [--list]
                                       # 校验规则与文档内路径引用可达性
  npx gov check author [args...]       # 检查 Git commit 作者与 AI 署名（兼容别名 attribution / attr）
`;

const USAGE_PROJECT = `用法:
  npx gov project init --target <dir> [--project-name <name>] [--mode <personal|team>] [--apps <a,b>] [--add-app <c>] [--dry-run]
  npx gov project sync --root <workspace> [--repos <a,b>] [--check]
  npx gov project verify --target <dir> [--dry-run] [--replace-verifier]
  npx gov project status --target <dir>       # 只读列出项目治理组件状态
  npx gov project upgrade --target <dir>      # 只读升级预览（dry-run，不修改业务仓）
`;

const USAGE_INSTALL = '用法: npx gov install [--mode <personal|team|core>] [--overwrite-all] [--dev] [--skip-skills] [--from <dir>] [--agents <列表|all|detected>]';

const ALIASES = {
  '--install': 'install',
  '--uninstall': 'uninstall',
  '--update': 'update',
  '--status': 'status',
  '--version': 'version',
  '--doctor': 'doctor',
  '--repair': 'repair',
  '--rollback': 'rollback',
};

function out(text) { process.stdout.write(`${text}\n`); }
function err(text) { process.stderr.write(`${text}\n`); }

function unameS() {
  const r = spawnSync('uname', ['-s'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? r.stdout.trim() : process.platform;
}

const MSYS_LIKE = /^(MINGW|MSYS|CYGWIN)/.test(unameS());

const PYTHON_ENV = {
  ...process.env,
  PYTHONDONTWRITEBYTECODE: '1',
  PYTHONUTF8: '1',
};

function resolvePython() {
  const candidates = MSYS_LIKE ? ['python', 'python3'] : ['python3', 'python'];
  for (const cmd of candidates) {
    const r = spawnSync(cmd, ['-c', 'import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)'], {
      stdio: 'ignore',
      env: PYTHON_ENV,
    });
    if (r.status === 0) return cmd;
  }
  err('错误: 需要 Python 3.9 或更高版本运行治理脚本。');
  process.exit(1);
}

function finish(result) {
  if (result.error) {
    err(`错误: 无法执行: ${result.error.message}`);
    process.exit(127);
  }
  if (result.signal) {
    process.kill(process.pid, result.signal);
  }
  process.exit(result.status ?? 1);
}

function exec(cmd, args, opts = {}) {
  finish(spawnSync(cmd, args, { stdio: 'inherit', env: PYTHON_ENV, ...opts }));
}

function execBash(script, args = []) {
  exec('bash', [script, ...args]);
}

function execPython(args, opts = {}) {
  exec(resolvePython(), args, opts);
}

function compareVersion(a, b) {
  const left = Array.isArray(a) ? a : String(a).replace(/^v/, '').split('.').map(Number);
  const right = Array.isArray(b) ? b : String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

function maybeHintUpdate() {
  if (!process.stdout.isTTY || process.env.CI || process.env.AGENTS_GOVERNANCE_NO_UPDATE_CHECK === '1') return;

  let current = '';
  try {
    current = fs.readFileSync(path.join(REPO_DIR, 'VERSION'), 'utf8').trim();
  } catch {
    return;
  }
  const semver = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  if (!semver.test(current)) return;

  const cache = path.join(os.homedir(), '.local', 'state', 'agents-governance', 'update-check.json');
  let latest = '';
  try {
    const data = JSON.parse(fs.readFileSync(cache, 'utf8'));
    if (Date.now() / 1000 - Number(data.ts || 0) < 86400) latest = String(data.latest || '');
  } catch {
    // 缓存缺失或损坏时重新探测。
  }

  if (!latest) {
    const r = spawnSync('git', ['-C', REPO_DIR, 'ls-remote', '--tags', 'origin', 'refs/tags/v*'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    if (r.status === 0) {
      let best = null;
      for (const line of r.stdout.split('\n')) {
        const parts = line.trim().split('\t');
        if (parts.length !== 2 || parts[1].endsWith('^{}')) continue;
        const m = /^refs\/tags\/(v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))$/.exec(parts[1]);
        if (!m) continue;
        const key = [Number(m[2]), Number(m[3]), Number(m[4])];
        if (!best || compareVersion(key, best.key) > 0) best = { key, tag: m[1] };
      }
      if (best) latest = best.tag;
    }
    try {
      fs.mkdirSync(path.dirname(cache), { recursive: true });
      fs.writeFileSync(cache, `${JSON.stringify({ ts: Date.now() / 1000, latest })}\n`);
    } catch {
      // 缓存写失败不影响命令结果。
    }
  }

  const match = semver.exec(latest);
  if (match && compareVersion(match.slice(1).map(Number), current) > 0) {
    err(`提示: 发现新版本 ${latest}（当前 ${current}），运行 npx gov update --version ${latest} 升级。`);
  }
}

function runInstall(argv) {
  let mode = '';
  let overwrite = false;
  let dev = false;
  let skipSkills = false;
  let from = '';
  let agentsArg;

  while (argv.length > 0) {
    const arg = argv.shift();
    if (arg === '-h' || arg === '--help') {
      out(USAGE_INSTALL);
      process.exit(0);
    } else if (arg === '--mode') {
      if (argv.length === 0) {
        err(USAGE_INSTALL);
        process.exit(2);
      }
      const value = argv.shift();
      if (!['personal', 'team', 'core'].includes(value)) {
        err(`错误: 无效的 mode: ${value}（可选: personal / team / core）`);
        process.exit(2);
      }
      mode = value;
    } else if (arg === '--overwrite-all') {
      overwrite = true;
    } else if (arg === '--dev') {
      dev = true;
    } else if (arg === '--skip-skills') {
      skipSkills = true;
    } else if (arg === '--from') {
      if (argv.length === 0) { err(USAGE_INSTALL); process.exit(2); }
      from = argv.shift();
    } else if (arg === '--agents') {
      if (argv.length === 0) { err(USAGE_INSTALL); process.exit(2); }
      agentsArg = argv.shift();
    } else {
      err(USAGE_INSTALL);
      process.exit(2);
    }
  }

  if (from) {
    try { process.exit(release.installPackage(path.resolve(from))); }
    catch (e) { err(`错误: ${e.message}`); process.exit(1); }
  }

  const deployArgs = [path.join(INTERNAL_DIR, 'deploy.py')];
  // 解析 agent 选择：显式 --agents > 已保存选择 > 交互式询问（仅 TTY）> 全部。
  let selectedAgents = null;
  try {
    if (agentsArg !== undefined) {
      selectedAgents = agentCatalog.parseSelection(agentsArg);
      agentCatalog.saveSelection(selectedAgents);
    } else {
      selectedAgents = agentCatalog.savedSelection();
      if (process.stdin.isTTY && process.stdout.isTTY) {
        selectedAgents = agentCatalog.promptSelection(agentCatalog.detect(), selectedAgents);
        agentCatalog.saveSelection(selectedAgents);
      }
    }
  } catch (e) {
    err(`错误: ${e.message}`);
    process.exit(2);
  }
  if (selectedAgents) PYTHON_ENV.AGENTS_GOVERNANCE_AGENTS = selectedAgents.join(',');

  // 新的安装链路：默认先构建（带门禁）再从发布包安装；--dev 跳过门禁。
  // 需要旧事务语义的显式参数（--mode / --overwrite-all / --skip-skills）仍委托既有实现。
  if (!mode && !overwrite) {
    try {
      release.build(dev);
      const code = release.installPackage(release.RELEASE_DIR, { skipSkills, agents: selectedAgents });
      if (code === 0) {
        spawnSync('bash', [path.join(INTERNAL_DIR, 'install-gov-launcher.sh')], { stdio: 'inherit', env: PYTHON_ENV });
      }
      process.exit(code);
    } catch (e) {
      err(`错误: ${e.message}`);
      process.exit(1);
    }
  }

  if (mode) deployArgs.push('--mode', mode);
  if (overwrite) deployArgs.push('--overwrite-all');
  if (dev) deployArgs.push('--dev');
  if (skipSkills) deployArgs.push('--skip-skills');
  execPython(deployArgs);

  out('Claude 官方最佳实践建议复查历史宽泛授权。只读预览：npx gov claude');
  if (process.stdin.isTTY && process.stdout.isTTY) {
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('现在检查用户配置并逐项询问是否移除？[y/N] ', (answer) => {
      rl.close();
      if (['y', 'Y', 'yes', 'YES'].includes(answer)) {
        execPython([path.join(INTERNAL_DIR, 'claude_settings.py'), '--cleanup']);
      }
      maybeHintUpdate();
    });
    return;
  }
  maybeHintUpdate();
}

function runBuild(argv) {
  let dev = false;
  while (argv.length > 0) {
    const arg = argv.shift();
    if (arg === '--dev') dev = true;
    else if (arg === '-h' || arg === '--help') { out('用法: npx gov build [--dev]'); process.exit(0); }
    else { err('用法: npx gov build [--dev]'); process.exit(2); }
  }
  try { process.exit(release.build(dev)); }
  catch (e) { err(`错误: ${e.message}`); process.exit(1); }
}

function runCheck(argv) {
  if (argv.length === 0) argv.push('all');
  const sub = argv.shift();

  if (['-h', '--help', 'help'].includes(sub)) {
    out(USAGE_CHECK);
    process.exit(0);
  }

  if (sub === 'all' || sub === 'version') {
    const usage = `用法: npx gov check ${sub}`;
    if (argv.length === 1 && ['-h', '--help'].includes(argv[0])) {
      out(usage);
      process.exit(0);
    }
    if (argv.length !== 0) {
      err(usage);
      process.exit(2);
    }
    if (sub === 'version') execBash(path.join(INTERNAL_DIR, 'check-version-bump.sh'));
    else {
      const first = spawnSync('bash', [path.join(INTERNAL_DIR, 'check-version-bump.sh')], { stdio: 'inherit', env: PYTHON_ENV });
      if (first.error) finish(first);
      if (first.signal) process.kill(process.pid, first.signal);
      if (first.status !== 0) process.exit(first.status ?? 1);
      execBash(path.join(INTERNAL_DIR, 'check-rule-paths.sh'));
    }
    return;
  }

  if (sub === 'paths') execBash(path.join(INTERNAL_DIR, 'check-rule-paths.sh'), argv);
  else if (['author', 'attribution', 'attr'].includes(sub)) execBash(path.join(SCRIPTS_DIR, 'check-commit-attribution.sh'), argv);
  else {
    err(`错误: 未知的 check 子命令: ${sub}`);
    err(USAGE_CHECK);
    process.exit(2);
  }
}

function runProject(argv) {
  if (argv.length === 0) {
    err(USAGE_PROJECT);
    process.exit(2);
  }
  const sub = argv.shift();

  if (['-h', '--help', 'help'].includes(sub)) {
    out(USAGE_PROJECT);
    process.exit(0);
  }
  if (sub === 'init') execPython([path.join(INTERNAL_DIR, 'init_project_governance.py'), ...argv]);
  else if (sub === 'sync') execBash(path.join(INTERNAL_DIR, 'sync-project-governance.sh'), argv);
  else if (sub === 'verify') execPython([path.join(INTERNAL_DIR, 'init_project_governance.py'), 'verify', ...argv]);
  else if (['status', 'upgrade'].includes(sub)) execPython([path.join(INTERNAL_DIR, 'project_upgrade.py'), sub, ...argv]);
  else {
    err(`错误: 未知的 project 子命令: ${sub}`);
    err(USAGE_PROJECT);
    process.exit(2);
  }
}

function runTest(argv) {
  const usage = '用法: npx gov test';
  if (argv.length === 1 && ['-h', '--help'].includes(argv[0])) {
    out(usage);
    process.exit(0);
  }
  if (argv.length !== 0) {
    err(usage);
    process.exit(2);
  }
  execBash(path.join(REPO_DIR, 'tests', 'run-all.sh'));
}

function readPackageStatus() {
  const file = path.join(process.env.AGENTS_GOVERNANCE_TEST_HOME || os.homedir(), '.local', 'state', 'agents-governance', 'installation.json');
  if (!fs.existsSync(file)) return false;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).schema === 2; }
  catch { return false; }
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    err(USAGE);
    process.exit(2);
  }
  const rawCmd = argv.shift();
  const cmd = ALIASES[rawCmd] || rawCmd;

  if (['-h', '--help', 'help'].includes(cmd)) {
    out(USAGE);
    process.exit(0);
  }
  if (cmd === 'install') runInstall(argv);
  else if (cmd === 'update') execBash(path.join(INTERNAL_DIR, 'update.sh'), argv);
  else if (cmd === 'status' && release.printStatus()) process.exit(0);
  else if (cmd === 'build') runBuild(argv);
  else if (cmd === 'agents') process.exit(agentCatalog.printAgents(argv.includes('--json')));
  else if (cmd === 'uninstall') process.exit(uninstall.run(argv));
  else if (cmd === 'rollback' && argv.includes('--help')) { out('用法: npx gov rollback'); process.exit(0); }
  else if (cmd === 'rollback' && readPackageStatus()) {
    try { process.exit(release.rollbackPackage()); }
    catch (e) { err(`错误: ${e.message}`); process.exit(1); }
  }
  else if (['status', 'version', 'doctor', 'repair', 'rollback'].includes(cmd)) execPython([path.join(INTERNAL_DIR, 'gov_status.py'), cmd, ...argv]);
  else if (cmd === 'claude') execPython([path.join(INTERNAL_DIR, 'claude_settings.py'), ...argv]);
  else if (cmd === 'distribute') execBash(path.join(INTERNAL_DIR, 'distribute.sh'), argv);
  else if (cmd === 'skills') execPython([path.join(INTERNAL_DIR, 'skills.py'), ...argv]);
  else if (cmd === 'check') runCheck(argv);
  else if (cmd === 'project') runProject(argv);
  else if (cmd === 'approval') execPython(['-I', path.join(KIT_DIR, 'approval.py'), ...argv]);
  else if (cmd === 'verify') execPython([path.join(INTERNAL_DIR, 'verify.py'), ...argv]);
  else if (cmd === 'test') runTest(argv);
  else {
    err(`错误: 未知命令: ${cmd}`);
    err(USAGE);
    process.exit(2);
  }
}

main();

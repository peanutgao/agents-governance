'use strict';

// 发布包构建与消费：把源码状态与分发产物解耦。门禁在 build 执行，install 只消费发布包。
// 阶段 2 只覆盖 VERSION + global 规则；后续阶段逐步纳入 scripts / skills。

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const agentCatalog = require('./agents');

const REPO = path.resolve(__dirname, '..');
const RELEASE_DIR = path.join(REPO, 'dist', 'gov-release');
const INTERNAL = path.join(REPO, 'scripts', 'internal');

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function listFiles(dir, base = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

function runGate(cmd, args, label) {
  const result = spawnSync(cmd, args, { cwd: REPO, stdio: 'inherit' });
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  if (result.signal) throw new Error(`${label}: 被信号 ${result.signal} 终止`);
  if (result.status !== 0) throw new Error(`${label} 失败（exit ${result.status}）`);
}

function build(dev) {
  const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('VERSION 不是严格的 SemVer');

  if (!dev) {
    runGate('bash', [path.join(INTERNAL, 'check-version-bump.sh')], '版本门禁');
    runGate('bash', [path.join(INTERNAL, 'check-rule-paths.sh')], '路径门禁');
    runGate('bash', [path.join(REPO, 'tests', 'run-all.sh')], '本地测试门禁');
  }

  fs.rmSync(RELEASE_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(RELEASE_DIR, 'global'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'VERSION'), path.join(RELEASE_DIR, 'VERSION'));
  fs.cpSync(path.join(REPO, 'global'), path.join(RELEASE_DIR, 'global'), { recursive: true });

  let source = 'working-tree';
  if (!dev) {
    const r = spawnSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
    if (r.status === 0) source = r.stdout.trim();
  }

  const files = listFiles(RELEASE_DIR, RELEASE_DIR).filter((f) => f !== 'manifest.json');
  const manifest = {
    schema: 1,
    version,
    source,
    dev: Boolean(dev),
    built_at: new Date().toISOString(),
    files: files.map((f) => ({ path: f, sha256: sha256(path.join(RELEASE_DIR, f)) })),
  };
  fs.writeFileSync(path.join(RELEASE_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  process.stdout.write(`==> 发布包已构建: ${RELEASE_DIR}\n`);
  process.stdout.write(`    版本 ${version} / ${files.length} 个文件 / 来源 ${source}${dev ? '（开发模式，跳过门禁）' : ''}\n`);
  return 0;
}

function verifyPackage(dir) {
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`发布包缺少 manifest.json: ${dir}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.schema !== 1) throw new Error(`不支持的发布包 schema: ${manifest.schema}`);
  for (const entry of manifest.files) {
    const file = path.join(dir, entry.path);
    if (!fs.existsSync(file) || sha256(file) !== entry.sha256) {
      throw new Error(`发布包内容校验失败: ${entry.path}`);
    }
  }
  return manifest;
}

function deviceHome() {
  return process.env.AGENTS_GOVERNANCE_TEST_HOME || os.homedir();
}

function ruleTargets(selected) {
  const allowed = selected ? new Set(selected) : null;
  return agentCatalog.CATALOG
    .filter((a) => !['codex', 'copilot', 'workbuddy-ai'].includes(a.id) && a.rule)
    .filter((a) => !allowed || allowed.has(a.id));
}

function installRules(dir, home, canonical, selected) {
  const rule = fs.readFileSync(path.join(dir, 'global', 'AGENTS.md'));
  const allowed = selected ? new Set(selected) : null;
  const on = (id) => !allowed || allowed.has(id);

  // Copilot CLI 只认自己的文件名，写内容副本。
  if (on('copilot')) {
    const copilot = path.join(home, '.copilot', 'copilot-instructions.md');
    fs.mkdirSync(path.dirname(copilot), { recursive: true });
    fs.writeFileSync(copilot, rule);
  }

  // WorkBuddy 用户级规则需要 frontmatter。
  if (on('workbuddy-ai')) {
    const workbuddy = path.join(home, '.workbuddy-ai', 'rules', 'agents-governance.md');
    fs.mkdirSync(path.dirname(workbuddy), { recursive: true });
    fs.writeFileSync(workbuddy, Buffer.concat([
      Buffer.from('---\nalwaysApply: true\nenabled: true\n---\n\n'),
      rule,
    ]));
  }

  for (const agent of ruleTargets(selected)) {
    const target = path.join(home, ...agent.rule.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target) || fs.lstatSync(target, { throwIfNoEntry: false })) {
      fs.rmSync(target, { recursive: false, force: true });
    }
    if (process.platform === 'win32') fs.copyFileSync(canonical, target);
    else fs.symlinkSync(canonical, target);
  }
}

function managedPaths(home) {
  return [
    path.join(home, '.codex', 'AGENTS.md'),
    path.join(home, '.codex', '.gov-version'),
    ...ruleTargets(null).map((a) => path.join(home, ...a.rule.split('/'))),
    path.join(home, '.workbuddy-ai', 'rules', 'agents-governance.md'),
    path.join(home, '.copilot', 'copilot-instructions.md'),
  ];
}

function createSnapshot(home) {
  const root = path.join(home, '.codex', '.gov-backup');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(root, stamp);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [];
  managedPaths(home).forEach((target, index) => {
    if (fs.lstatSync(target, { throwIfNoEntry: false })) {
      fs.cpSync(target, path.join(dir, String(index)), { recursive: true, dereference: false });
      lines.push(`${index}\t${target}\tpresent`);
    } else {
      lines.push(`${index}\t${target}\tabsent`);
    }
  });
  fs.writeFileSync(path.join(dir, 'manifest'), `${lines.join('\n')}\n`);
  return dir;
}

function rollbackPackage() {
  const home = deviceHome();
  const root = path.join(home, '.codex', '.gov-backup');
  if (!fs.existsSync(root)) throw new Error('没有可回滚的快照');
  const dirs = fs.readdirSync(root)
    .filter((name) => /^\d/.test(name) && fs.statSync(path.join(root, name)).isDirectory())
    .sort()
    .reverse();
  if (dirs.length === 0) throw new Error('没有可回滚的快照');
  const dir = path.join(root, dirs[0]);
  const manifest = path.join(dir, 'manifest');
  if (!fs.existsSync(manifest)) throw new Error(`快照清单缺失: ${manifest}`);

  for (const line of fs.readFileSync(manifest, 'utf8').trim().split('\n')) {
    const [index, target, state] = line.split('\t');
    if (!target) continue;
    if (state === 'absent') {
      fs.rmSync(target, { recursive: true, force: true });
      continue;
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.join(dir, index), target, { recursive: true, dereference: false, force: true });
  }
  const stateFile = path.join(home, '.local', 'state', 'agents-governance', 'installation.json');
  if (fs.existsSync(stateFile)) {
    const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (data.schema === 2) {
      data.status = 'rolled-back';
      data.updated = Math.floor(Date.now() / 1000);
      fs.writeFileSync(stateFile, `${JSON.stringify(data, null, 2)}\n`);
    }
  }
  process.stdout.write(`==> 已回滚到快照 ${dirs[0]}\n`);
  return 0;
}

function syncSkills(home, skipSkills, selected) {
  if (skipSkills) return;
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' };
  if (selected) env.AGENTS_GOVERNANCE_AGENTS = selected.join(',');
  const py = spawnSync('python3', ['-B', path.join(INTERNAL, 'skills.py'), 'sync', '--home', home, '--keep-conflicts'], {
    cwd: REPO, stdio: 'inherit', env,
  });
  if (py.error) throw new Error(`Skills 同步失败: ${py.error.message}`);
  if (py.status !== 0) throw new Error(`Skills 同步失败（exit ${py.status}）`);
}

function installPackage(dir, opts = {}) {
  const manifest = verifyPackage(dir);
  const home = deviceHome();
  const codex = path.join(home, '.codex');
  const state = path.join(home, '.local', 'state', 'agents-governance');
  fs.mkdirSync(codex, { recursive: true });
  fs.mkdirSync(state, { recursive: true });

  const ruleSrc = path.join(dir, 'global', 'AGENTS.md');
  if (!fs.existsSync(ruleSrc)) throw new Error('发布包缺少 global/AGENTS.md');

  try {
    createSnapshot(home);
    const canonical = path.join(codex, 'AGENTS.md');
    fs.copyFileSync(ruleSrc, canonical);
    fs.writeFileSync(path.join(codex, '.gov-version'), `${manifest.version}\n`);
    installRules(dir, home, canonical, opts.agents);
    syncSkills(home, opts.skipSkills, opts.agents);

    const installation = {
      schema: 2,
      status: 'complete',
      version: manifest.version,
      repo: REPO,
      source: manifest.source,
      from: dir,
      updated: Math.floor(Date.now() / 1000),
      agents: opts.agents || null,
    };
    fs.writeFileSync(path.join(state, 'installation.json'), `${JSON.stringify(installation, null, 2)}\n`);
  } catch (error) {
    rollbackPackage();
    throw error;
  }
  process.stdout.write(`==> 已从发布包安装 ${manifest.version} 到 ${home}\n`);
  return 0;
}

function readStatus() {
  const file = path.join(deviceHome(), '.local', 'state', 'agents-governance', 'installation.json');
  if (!fs.existsSync(file)) return null;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return data.schema === 2 ? data : null;
}

function printStatus() {
  const data = readStatus();
  if (!data) return false;
  process.stdout.write(`安装版本    ${data.version}\n`);
  process.stdout.write(`仓库版本    ${fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim()}\n`);
  process.stdout.write(`整机状态    ${data.status}\n`);
  process.stdout.write(`发布包      ${data.from}\n`);
  process.stdout.write(`来源        ${data.source}\n`);
  return true;
}

module.exports = { RELEASE_DIR, build, verifyPackage, installPackage, rollbackPackage, printStatus };

'use strict';

// 卸载：移除规则入口、受管 Skills、launcher、PATH 注入与状态目录。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const agentCatalog = require('./agents');

function deviceHome() {
  return process.env.AGENTS_GOVERNANCE_TEST_HOME || os.homedir();
}

function stateDir(home) {
  return path.join(home, '.local', 'state', 'agents-governance');
}

function managedSkillPaths(home) {
  const file = path.join(stateDir(home), 'skills', 'state.json');
  if (!fs.existsSync(file)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Object.keys(data.managed || {});
  } catch {
    return [];
  }
}

function launcherPath(home) {
  return path.join(home, '.local', 'bin', 'gov');
}

function isManagedLauncher(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return text.includes('agents-governance') || text.includes('agents_governance');
  } catch {
    return false;
  }
}

function profileFiles(home) {
  return ['.zshrc', '.bashrc', '.bash_profile', '.profile']
    .map((name) => path.join(home, name))
    .filter((file) => fs.existsSync(file));
}

const PATH_BLOCK_MARKER = '# agents-governance: 稳定 gov 命令入口';

function hasPathBlock(file) {
  try {
    return fs.readFileSync(file, 'utf8').includes(PATH_BLOCK_MARKER);
  } catch {
    return false;
  }
}

function removePathBlock(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === PATH_BLOCK_MARKER) {
      // 跳过标记行及其后的 PATH export 行（以及可能的前导空行）。
      if (i + 1 < lines.length && lines[i + 1].includes('export PATH=')) i += 1;
      if (out.length && out[out.length - 1] === '') out.pop();
      continue;
    }
    out.push(lines[i]);
  }
  fs.writeFileSync(file, out.join('\n'));
}

function buildPlan(home, keepState) {
  const items = [];
  const add = (target, label) => {
    if (fs.existsSync(target) || fs.lstatSync(target, { throwIfNoEntry: false })) {
      items.push({ target, label });
    }
  };

  // 规则入口：真源、软链/副本、特殊目标与快照。
  add(path.join(home, '.codex', 'AGENTS.md'), '规则真源');
  add(path.join(home, '.codex', '.gov-version'), '版本标记');
  add(path.join(home, '.codex', '.gov-backup'), '分发快照');
  for (const agent of agentCatalog.CATALOG) {
    if (agent.id === 'codex' || !agent.rule) continue;
    add(path.join(home, ...agent.rule.split('/')), `规则入口 (${agent.name})`);
  }

  // 受管 Skills。
  for (const target of managedSkillPaths(home)) {
    add(target, 'Skill');
  }

  // launcher 与 PATH 注入。
  const launcher = launcherPath(home);
  if (isManagedLauncher(launcher)) items.push({ target: launcher, label: 'launcher' });
  for (const file of profileFiles(home)) {
    if (hasPathBlock(file)) items.push({ target: file, label: 'PATH 注入', pathBlock: true });
  }

  // 状态目录。
  if (!keepState) add(stateDir(home), '状态目录');

  return items;
}

function applyPlan(items) {
  for (const item of items) {
    if (item.pathBlock) {
      removePathBlock(item.target);
      continue;
    }
    fs.rmSync(item.target, { recursive: true, force: true });
  }
}

function confirm() {
  process.stdout.write('确认卸载以上内容？[y/N] ');
  const buf = Buffer.alloc(1);
  let line = '';
  for (;;) {
    let n;
    try {
      n = fs.readSync(0, buf, 0, 1, null);
    } catch (e) {
      if (e.code === 'EAGAIN') continue;
      throw e;
    }
    if (n === 0) break;
    const ch = buf.toString('utf8', 0, n);
    if (ch === '\n' || ch === '\r') break;
    line += ch;
  }
  return ['y', 'Y', 'yes', 'YES'].includes(line.trim());
}

function run(argv) {
  const dryRun = argv.includes('--dry-run');
  const keepState = argv.includes('--keep-state');
  const yes = argv.includes('--yes') || argv.includes('-y');
  for (const arg of argv) {
    if (!['--dry-run', '--keep-state', '--yes', '-y', '-h', '--help'].includes(arg)) {
      process.stderr.write('用法: npx gov uninstall [--dry-run] [--keep-state] [--yes]\n');
      return 2;
    }
  }
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write('用法: npx gov uninstall [--dry-run] [--keep-state] [--yes]\n');
    return 0;
  }

  const home = deviceHome();
  const items = buildPlan(home, keepState);
  if (items.length === 0) {
    process.stdout.write('==> 没有需要卸载的内容。\n');
    return 0;
  }

  process.stdout.write('将移除：\n');
  for (const item of items) {
    const rel = item.pathBlock ? item.target : item.target;
    process.stdout.write(`  - ${rel}  (${item.label})\n`);
  }

  if (dryRun) {
    process.stdout.write('==> 预演模式，未做任何修改。\n');
    return 0;
  }
  if (!yes) {
    if (!process.stdin.isTTY) {
      process.stderr.write('错误: 非交互环境卸载需要显式传 --yes。\n');
      return 2;
    }
    if (!confirm()) {
      process.stdout.write('已取消。\n');
      return 1;
    }
  }

  applyPlan(items);
  process.stdout.write(`==> 已卸载 ${items.length} 项。\n`);
  return 0;
}

module.exports = { run, buildPlan, deviceHome };

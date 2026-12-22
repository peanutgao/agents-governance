'use strict';

// npx 入口 bin/gov.js 的路由、参数失败关闭与 install 参数展开回归。
// 内部脚本用 stub 替换，全部在临时目录中执行，不触碰真实 HOME。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { after, test } = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const GOV = path.join(ROOT, 'bin', 'gov.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-governance-gov-node-'));
const FIXTURE = path.join(TMP, 'fixture');

fs.mkdirSync(path.join(FIXTURE, 'bin'), { recursive: true });
fs.mkdirSync(path.join(FIXTURE, 'scripts', 'internal'), { recursive: true });
fs.copyFileSync(GOV, path.join(FIXTURE, 'bin', 'gov.js'));
fs.copyFileSync(path.join(ROOT, 'bin', 'release.js'), path.join(FIXTURE, 'bin', 'release.js'));
fs.copyFileSync(path.join(ROOT, 'bin', 'agents.js'), path.join(FIXTURE, 'bin', 'agents.js'));
fs.copyFileSync(path.join(ROOT, 'bin', 'uninstall.js'), path.join(FIXTURE, 'bin', 'uninstall.js'));
fs.copyFileSync(path.join(ROOT, 'VERSION'), path.join(FIXTURE, 'VERSION'));
fs.writeFileSync(
  path.join(FIXTURE, 'scripts', 'internal', 'skills.py'),
  '# no-op stub for package install tests\n',
);
fs.writeFileSync(
  path.join(FIXTURE, 'scripts', 'internal', 'update.sh'),
  '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$GOV_TEST_UPDATE_OUT"\n',
);
fs.writeFileSync(
  path.join(FIXTURE, 'scripts', 'internal', 'deploy.py'),
  [
    'import os',
    'import sys',
    'from pathlib import Path',
    '',
    'out = os.environ.get("GOV_TEST_ARGS_OUT", "")',
    'if out:',
    '    Path(out).write_text("\\n".join(sys.argv[1:]), encoding="utf-8")',
    '',
  ].join('\n'),
);

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function invoke(args, env = {}) {
  return spawnSync(process.execPath, [path.join(FIXTURE, 'bin', 'gov.js'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('help 与子命令帮助退出 0', () => {
  for (const args of [['--help'], ['-h'], ['help'], ['install', '--help']]) {
    const r = invoke(args);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stdout, /npx gov/);
  }
});

test('缺少命令、未知命令、非法参数退出 2', () => {
  const cases = [
    [],
    ['unknown-cmd'],
    ['install', '--unknown'],
    ['install', '--mode'],
    ['install', '--mode', 'bogus'],
    ['check', 'unknown-sub'],
    ['project'],
    ['project', 'unknown-sub'],
    ['test', '--unknown'],
  ];
  for (const args of cases) {
    const r = invoke(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
  }
});

test('build --dev 与 install --from 发布包闭环', () => {
  fs.mkdirSync(path.join(FIXTURE, 'global'), { recursive: true });
  fs.writeFileSync(path.join(FIXTURE, 'global', 'AGENTS.md'), '# dev rules\n');
  const pkg = path.join(FIXTURE, 'dist', 'gov-release');

  const built = invoke(['build', '--dev']);
  assert.equal(built.status, 0, built.stderr);
  assert.ok(fs.existsSync(path.join(pkg, 'manifest.json')));

  const home = path.join(TMP, 'pkg-home');
  fs.mkdirSync(home, { recursive: true });
  const installed = invoke(['install', '--from', pkg], { AGENTS_GOVERNANCE_TEST_HOME: home });
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'), '# dev rules\n');
  assert.ok(fs.existsSync(path.join(home, '.claude', 'CLAUDE.md')));
  assert.match(fs.readFileSync(path.join(home, '.workbuddy-ai', 'rules', 'agents-governance.md'), 'utf8'), /^---\nalwaysApply: true/);

  const second = invoke(['install', '--from', pkg], { AGENTS_GOVERNANCE_TEST_HOME: home });
  assert.equal(second.status, 0, second.stderr);
  fs.writeFileSync(path.join(home, '.codex', 'AGENTS.md'), 'tampered\n');
  const rolled = invoke(['rollback'], { AGENTS_GOVERNANCE_TEST_HOME: home });
  assert.equal(rolled.status, 0, rolled.stderr);
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'), '# dev rules\n');
});

test('agents 列出支持项，install --agents 只装所选目标', () => {
  const list = invoke(['agents', '--json']);
  assert.equal(list.status, 0, list.stderr);
  const parsed = JSON.parse(list.stdout);
  assert.ok(parsed.agents.some((a) => a.id === 'claude-code'));

  const home = path.join(TMP, 'agents-home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
  const installed = invoke(['install', '--dev', '--skip-skills', '--agents', 'claude-code,codex'], {
    AGENTS_GOVERNANCE_TEST_HOME: home,
  });
  assert.equal(installed.status, 0, installed.stderr);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'CLAUDE.md')));
  assert.ok(fs.existsSync(path.join(home, '.codex', 'AGENTS.md')));
  assert.ok(!fs.existsSync(path.join(home, '.gemini', 'AGENTS.md')));
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(home, '.local', 'state', 'agents-governance', 'agents.json'), 'utf8')).agents,
    ['claude-code', 'codex'],
  );
});

test('uninstall 清理规则、launcher、PATH 块与状态目录', () => {
  const home = path.join(TMP, 'uninstall-home');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(home, '.local', 'state', 'agents-governance', 'skills'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'AGENTS.md'), '# rules\n');
  fs.symlinkSync(path.join(home, '.codex', 'AGENTS.md'), path.join(home, '.claude', 'CLAUDE.md'));
  fs.writeFileSync(path.join(home, '.local', 'bin', 'gov'), '#!/usr/bin/env bash\n# agents-governance launcher\n');
  fs.writeFileSync(path.join(home, '.zshrc'), 'keep\n\n# agents-governance: 稳定 gov 命令入口\nexport PATH="$HOME/.local/bin:$PATH"\n');
  fs.writeFileSync(path.join(home, '.local', 'state', 'agents-governance', 'skills', 'state.json'), '{"managed":{}}');

  const dry = invoke(['uninstall', '--dry-run'], { AGENTS_GOVERNANCE_TEST_HOME: home });
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(fs.existsSync(path.join(home, '.codex', 'AGENTS.md')));

  const r = invoke(['uninstall', '--yes'], { AGENTS_GOVERNANCE_TEST_HOME: home });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(home, '.codex', 'AGENTS.md')));
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'CLAUDE.md')));
  assert.ok(!fs.existsSync(path.join(home, '.local', 'bin', 'gov')));
  assert.ok(!fs.existsSync(path.join(home, '.local', 'state', 'agents-governance')));
  assert.equal(fs.readFileSync(path.join(home, '.zshrc'), 'utf8'), 'keep\n');
});

test('uninstall 非交互无 --yes 时拒绝执行', () => {
  const home = path.join(TMP, 'uninstall-noninteractive');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'AGENTS.md'), '# rules\n');
  const r = invoke(['uninstall'], { AGENTS_GOVERNANCE_TEST_HOME: home });
  assert.equal(r.status, 2);
  assert.ok(fs.existsSync(path.join(home, '.codex', 'AGENTS.md')));
});

test('带 mode 的组合参数透传给 deploy.py', () => {
  const argsOut = path.join(TMP, 'dev-args.out');
  const r = invoke(['install', '--mode', 'team', '--dev', '--skip-skills'], { GOV_TEST_ARGS_OUT: argsOut });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(argsOut, 'utf8'), '--mode\nteam\n--dev\n--skip-skills');
});

test('--update 别名路由到 update 子命令', () => {
  const outFile = path.join(TMP, 'update-alias.out');
  const r = invoke(['--update', '--check-only'], { GOV_TEST_UPDATE_OUT: outFile });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(outFile, 'utf8').trim(), '--check-only');
});

test('install 带参时参数原样透传给 deploy.py', () => {
  const argsOut = path.join(TMP, 'install-with-args.out');
  const r = invoke(['install', '--mode', 'team', '--overwrite-all'], { GOV_TEST_ARGS_OUT: argsOut });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(argsOut, 'utf8'), '--mode\nteam\n--overwrite-all');
});

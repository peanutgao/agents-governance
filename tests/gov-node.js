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
fs.copyFileSync(path.join(ROOT, 'VERSION'), path.join(FIXTURE, 'VERSION'));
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

test('--update 别名路由到 update 子命令', () => {
  const outFile = path.join(TMP, 'update-alias.out');
  const r = invoke(['--update', '--check-only'], { GOV_TEST_UPDATE_OUT: outFile });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(outFile, 'utf8').trim(), '--check-only');
});

test('install 无参时 deploy.py 收到零个参数（bash 空数组回归）', () => {
  const argsOut = path.join(TMP, 'install-noargs.out');
  const r = invoke(['install'], { GOV_TEST_ARGS_OUT: argsOut });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /unbound variable/);
  assert.equal(fs.readFileSync(argsOut, 'utf8'), '');
});

test('install 带参时参数原样透传给 deploy.py', () => {
  const argsOut = path.join(TMP, 'install-with-args.out');
  const r = invoke(['install', '--mode', 'team', '--overwrite-all'], { GOV_TEST_ARGS_OUT: argsOut });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(argsOut, 'utf8'), '--mode\nteam\n--overwrite-all');
});

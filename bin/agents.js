'use strict';

// 受支持的 agent 清单、本机检测与安装目标选择。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// rule: 相对 home 的规则入口；skills: skills.py 的目标 id；probe: 检测用的目录与命令。
const CATALOG = [
  { id: 'codex', name: 'Codex', rule: '.codex/AGENTS.md', skills: 'codex', probe: { dirs: ['.codex'], cmds: ['codex'] } },
  { id: 'claude-code', name: 'Claude Code', rule: '.claude/CLAUDE.md', skills: 'claude-code', probe: { dirs: ['.claude'], cmds: ['claude'] } },
  { id: 'pi', name: 'pi', rule: '.pi/agent/AGENTS.md', skills: 'pi', probe: { dirs: ['.pi'], cmds: ['pi'] } },
  { id: 'omp', name: 'omp', rule: '.omp/agent/AGENTS.md', skills: 'omp', probe: { dirs: ['.omp'], cmds: ['omp'] } },
  { id: 'opencode', name: 'opencode', rule: '.config/opencode/AGENTS.md', skills: 'opencode', probe: { dirs: ['.config/opencode'], cmds: ['opencode'] } },
  { id: 'dsh', name: 'DeepSeek Harness', rule: '.dsh/AGENTS.md', skills: 'dsh', probe: { dirs: ['.dsh'], cmds: ['dsh'] } },
  { id: 'command-code', name: 'commandcode', rule: '.commandcode/AGENTS.md', skills: 'command-code', probe: { dirs: ['.commandcode'], cmds: ['commandcode'] } },
  { id: 'zed', name: 'Zed', rule: '.config/zed/AGENTS.md', skills: null, probe: { dirs: ['.config/zed'], cmds: ['zed'] } },
  { id: 'amp', name: 'Amp', rule: '.config/amp/AGENTS.md', skills: null, probe: { dirs: ['.config/amp'], cmds: ['amp'] } },
  { id: 'antigravity', name: 'Antigravity', rule: '.gemini/AGENTS.md', skills: 'antigravity', probe: { dirs: ['.gemini'], cmds: ['gemini'] } },
  { id: 'zcode', name: 'ZCode', rule: '.zcode/AGENTS.md', skills: 'zcode', probe: { dirs: ['.zcode'], cmds: ['zcode'] } },
  { id: 'copilot', name: 'Copilot CLI', rule: '.copilot/copilot-instructions.md', skills: null, probe: { dirs: ['.copilot'], cmds: ['copilot'] } },
  { id: 'workbuddy-ai', name: 'WorkBuddy', rule: '.workbuddy-ai/rules/agents-governance.md', skills: 'workbuddy-ai', probe: { dirs: ['.workbuddy-ai'], cmds: ['workbuddy'] } },
];

const IDS = CATALOG.map((a) => a.id);

function deviceHome() {
  return process.env.AGENTS_GOVERNANCE_TEST_HOME || os.homedir();
}

function onPath(cmd) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return dirs.some((dir) => fs.existsSync(path.join(dir, cmd)));
}

function detect(home = deviceHome()) {
  return CATALOG.map((agent) => {
    const byDir = agent.probe.dirs.some((d) => fs.existsSync(path.join(home, d)));
    const byCmd = agent.probe.cmds.some((c) => onPath(c));
    return { id: agent.id, name: agent.name, detected: byDir || byCmd, byDir, byCmd };
  });
}

function selectionFile() {
  return path.join(deviceHome(), '.local', 'state', 'agents-governance', 'agents.json');
}

function savedSelection() {
  try {
    const data = JSON.parse(fs.readFileSync(selectionFile(), 'utf8'));
    if (Array.isArray(data.agents) && data.agents.every((id) => IDS.includes(id))) return data.agents;
  } catch { /* ignore */ }
  return null;
}

function saveSelection(agents) {
  const file = selectionFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ agents }, null, 2)}\n`);
}

function parseSelection(raw) {
  const value = String(raw).trim();
  if (value === 'all') return [...IDS];
  if (value === 'none') return [];
  if (value === 'detected') return detect().filter((a) => a.detected).map((a) => a.id);
  const parts = value.split(',').map((s) => s.trim()).filter(Boolean);
  const bad = parts.filter((id) => !IDS.includes(id));
  if (bad.length) throw new Error(`不支持的 agent: ${bad.join(', ')}（可选: ${IDS.join(', ')}）`);
  return [...new Set(parts)];
}

function readLineSync() {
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
  return line;
}

function promptSelection(detected, preset) {
  const defaultIds = preset && preset.length
    ? preset
    : detected.some((a) => a.detected)
      ? detected.filter((a) => a.detected).map((a) => a.id)
      : [...IDS];
  process.stdout.write('检测到的 agent：\n');
  detected.forEach((a, i) => {
    process.stdout.write(`  ${i + 1}. ${a.name}${a.detected ? '  [已检测到]' : ''}\n`);
  });
  process.stdout.write(`选择安装目标（编号，逗号分隔；a=全部；回车=默认 ${defaultIds.length} 个）: `);
  const text = readLineSync().trim().toLowerCase();
  if (!text) return defaultIds;
  if (text === 'a' || text === 'all') return [...IDS];
  const picked = [];
  for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 1 || n > detected.length) {
      throw new Error(`无效的编号: ${part}`);
    }
    picked.push(detected[n - 1].id);
  }
  return [...new Set(picked)];
}

function printAgents(json) {
  const detected = detect();
  const selected = savedSelection();
  if (json) {
    process.stdout.write(`${JSON.stringify({ agents: detected, selected }, null, 2)}\n`);
    return 0;
  }
  process.stdout.write('受支持的 agent：\n');
  for (const a of detected) {
    const mark = a.detected ? '✓' : ' ';
    const sel = selected && selected.includes(a.id) ? ' *' : '';
    process.stdout.write(`  ${mark} ${a.id.padEnd(14)} ${a.name}${sel}\n`);
  }
  process.stdout.write('\n* 表示当前已选安装目标；用 npx gov install --agents <列表> 设置。\n');
  return 0;
}

module.exports = { CATALOG, IDS, detect, parseSelection, savedSelection, saveSelection, promptSelection, printAgents };

#!/usr/bin/env bash
# 稳定命令入口：安装到 ~/.local/bin/gov，从任意目录定位受管治理仓并转发到 scripts/gov。
# 不覆盖已存在的同名命令；可用 AGENTS_GOVERNANCE_REPO 显式指定受管仓。
set -euo pipefail

HOME_DIR="${AGENTS_GOVERNANCE_TEST_HOME:-$HOME}"

find_repo() {
  if [[ -n "${AGENTS_GOVERNANCE_REPO:-}" ]]; then
    local explicit="${AGENTS_GOVERNANCE_REPO%/}"
    if [[ -f "$explicit/scripts/gov" ]]; then
      printf '%s\n' "$explicit"
      return 0
    fi
    printf '错误: AGENTS_GOVERNANCE_REPO 指向的目录缺少 scripts/gov: %s\n' "$explicit" >&2
    return 1
  fi
  # install 登记的仓库优先于历史 bootstrap 目录，避免 gov 仍指向旧版本。
  local record="$HOME_DIR/.local/state/agents-governance/installation.json"
  if [[ -f "$record" ]]; then
    local recorded
    recorded="$(python3 - "$record" <<'PY' 2>/dev/null || true
import json, sys
from pathlib import Path
try:
    repo = json.load(open(sys.argv[1], encoding="utf-8")).get("repo")
    if repo and Path(repo, "scripts", "gov").is_file():
        print(repo)
except Exception:
    pass
PY
)"
    if [[ -n "$recorded" && -f "$recorded/scripts/gov" ]]; then
      printf '%s\n' "$recorded"
      return 0
    fi
  fi

  local -a candidates=(
    "$HOME_DIR/.local/share/agents-governance/bootstrap/repo"
    "$HOME_DIR/.local/share/agent-governance/bootstrap/repo"
    "$HOME_DIR/.local/share/agents-governance/repo"
  )
  local candidate
  for candidate in "${candidates[@]}"; do
    if [[ -f "$candidate/scripts/gov" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

repo="$(find_repo)" || {
  printf '错误: 未找到受管治理仓。设置 AGENTS_GOVERNANCE_REPO 指向仓库根目录，或重新运行引导安装。\n' >&2
  exit 1
}
exec bash "$repo/scripts/gov" "$@"

#!/usr/bin/env bash
# 安装稳定 gov 命令入口到 ~/.local/bin，并确保该目录在后续 shell 的 PATH 中。
# 由 bootstrap 与 deploy（install）共用；AGENTS_GOVERNANCE_TEST_HOME 可将 HOME 隔离到测试目录。
set -euo pipefail

_self="${BASH_SOURCE[0]:-}"
[[ -f "$_self" ]] || _self="$0"
INTERNAL_DIR="$(cd "$(dirname "$_self")" && pwd)"
HOME_DIR="${AGENTS_GOVERNANCE_TEST_HOME:-$HOME}"
BIN_DIR="$HOME_DIR/.local/bin"
ENTRY="$BIN_DIR/gov"
TEMPLATE="$INTERNAL_DIR/gov-launcher.sh"

[[ -f "$TEMPLATE" ]] || { printf '错误: 缺少 gov 启动器模板: %s\n' "$TEMPLATE" >&2; exit 1; }

if [[ -e "$ENTRY" || -L "$ENTRY" ]]; then
  if ! grep -q '稳定命令入口' "$ENTRY" 2>/dev/null; then
    printf '提示: %s 已存在且非本方案入口，已跳过安装。\n' "$ENTRY"
    exit 0
  fi
fi

mkdir -p "$BIN_DIR"
tmp_entry="$(mktemp "$BIN_DIR/.gov.XXXXXX")"
cp "$TEMPLATE" "$tmp_entry"
chmod 755 "$tmp_entry"
mv -f "$tmp_entry" "$ENTRY"
printf '已安装稳定命令入口: %s\n' "$ENTRY"

case "$(basename "${SHELL:-}")" in
  zsh) profile="$HOME_DIR/.zshrc" ;;
  bash) profile="$HOME_DIR/.bashrc" ;;
  *) profile="$HOME_DIR/.profile" ;;
esac

if [[ -f "$profile" ]] && grep -q '\.local/bin' "$profile"; then
  printf 'PATH 已包含 %s（%s），无需修改。\n' "$BIN_DIR" "$profile"
  exit 0
fi

if [[ -f "$profile" && -s "$profile" ]]; then
  cp "$profile" "$profile.bak"
fi
if [[ ! -f "$profile" ]]; then
  : >"$profile"
fi
printf '\n# agents-governance: 稳定 gov 命令入口\nexport PATH="$HOME/.local/bin:$PATH"\n' >>"$profile"
printf '已将 %s 加入 PATH（%s）。\n' "$BIN_DIR" "$profile"

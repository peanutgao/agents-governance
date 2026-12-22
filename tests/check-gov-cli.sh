#!/usr/bin/env bash
# 统一 CLI 入口 scripts/gov 的路由、参数失败关闭与 scripts/ 顶层目录卫生测试。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GOV="$ROOT_DIR/scripts/gov"
TMP_BASE="${TMPDIR:-/tmp}"
TMP_BASE="${TMP_BASE%/}"
TEST_ROOT="$(mktemp -d "$TMP_BASE/agents-governance-gov-cli.XXXXXX")"
cleanup() { rm -rf "$TEST_ROOT"; }
trap cleanup EXIT

failures=0
pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s: %s\n' "$1" "${2:-}" >&2; failures=$((failures + 1)); }

expect_code() {
  local label="$1" expected="$2"
  shift 2
  local actual
  set +e
  "$@" >"$TEST_ROOT/$label.out" 2>&1
  actual=$?
  set -e
  if [[ "$actual" -eq "$expected" ]]; then
    pass "$label"
  else
    fail "$label" "expected exit $expected, got $actual"
    cat "$TEST_ROOT/$label.out" >&2 || true
  fi
}

# 1. scripts/ 顶层只保留 4 个公开入口 + internal/ 目录，避免平铺脚本回流（忽略 macOS .DS_Store）。
actual_entries="$(
  find "$ROOT_DIR/scripts" -mindepth 1 -maxdepth 1 ! -name '.DS_Store' -exec basename {} \; |
    LC_ALL=C sort | tr '\n' ','
)"
expected_entries="bootstrap.ps1,bootstrap.sh,check-commit-attribution.sh,gov,internal,"
if [[ "$actual_entries" == "$expected_entries" ]]; then
  pass scripts-top-level-layout
else
  fail scripts-top-level-layout "got '$actual_entries', expected '$expected_entries'"
fi

# 2. 帮助输出退出 0。
expect_code help-flag 0 bash "$GOV" --help
expect_code help-short 0 bash "$GOV" -h
expect_code help-subcmd 0 bash "$GOV" help
expect_code claude-help 0 bash "$GOV" claude --help
expect_code claude-no-bulk-approval 2 bash "$GOV" claude --yes
expect_code claude-missing-settings 0 bash "$GOV" claude --project "$TEST_ROOT"
py_cmd=python3
case "$(uname -s)" in
  MINGW*|MSYS*) py_cmd=python; export PYTHONUTF8=1 ;;
esac
"$py_cmd" -B "$ROOT_DIR/tests/claude_settings.py"
expect_code install-help 0 bash "$GOV" install --help
expect_code update-help 0 bash "$GOV" update --help
expect_code update-alias-help 0 bash "$GOV" --update --help
expect_code status-alias-help 0 bash "$GOV" --status --help
expect_code distribute-help 0 bash "$GOV" distribute --help
expect_code check-help 0 bash "$GOV" check --help
expect_code check-all-help 0 bash "$GOV" check all --help
expect_code check-version-help 0 bash "$GOV" check version --help
expect_code project-help 0 bash "$GOV" project --help
expect_code verify-help 0 bash "$GOV" verify --help
expect_code test-help 0 bash "$GOV" test --help
expect_code status-help 0 bash "$GOV" status --json --allow-unhealthy
expect_code version-cmd 0 bash "$GOV" version
expect_code doctor-help 0 bash "$GOV" doctor --allow-unhealthy

# 3. 缺参、空子命令、未知子命令与多余参数全部失败关闭（退出 2）。
expect_code missing-cmd 2 bash "$GOV"
expect_code empty-cmd 2 bash "$GOV" ""
expect_code unknown-cmd 2 bash "$GOV" unknown-cmd
expect_code install-extra-arg 2 bash "$GOV" install --unknown
expect_code install-mode-missing-value 2 bash "$GOV" install --mode
expect_code install-mode-invalid 2 bash "$GOV" install --mode bogus
expect_code update-extra-arg 2 bash "$GOV" update --unknown
expect_code update-version-missing 2 bash "$GOV" update --version
expect_code update-version-unsafe 2 bash "$GOV" update --version --evil
expect_code update-mode-invalid 2 bash "$GOV" update --mode bogus
expect_code project-init-add-app-and-mode-conflict 2 bash "$GOV" project init --target "$TEST_ROOT/x" --add-app a --mode team
expect_code distribute-empty-arg 2 bash "$GOV" distribute ""
expect_code check-empty-sub 2 bash "$GOV" check ""
expect_code check-all-extra-arg 2 bash "$GOV" check all --unknown
expect_code check-version-extra-arg 2 bash "$GOV" check version --unknown
expect_code check-unknown-sub 2 bash "$GOV" check unknown-sub
expect_code project-missing-sub 2 bash "$GOV" project
expect_code project-unknown-sub 2 bash "$GOV" project unknown-sub
expect_code project-verify-missing-target 2 bash "$GOV" project verify
expect_code verify-missing-sub 2 bash "$GOV" verify
expect_code verify-unknown-sub 2 bash "$GOV" verify unknown-sub
expect_code test-extra-arg 2 bash "$GOV" test --unknown

# 4. 各子命令真实路由连通（只读/dry-run/隔离 HOME，无副作用）。
expect_code route-check-paths-list 0 bash "$GOV" check paths --list
expect_code route-check-author-policy 0 bash "$GOV" check author --print-policy
expect_code route-check-attribution-policy 0 bash "$GOV" check attribution --print-policy
expect_code route-check-attr-alias 0 bash "$GOV" check attr --print-policy
expect_code route-skills-help 0 bash "$GOV" skills --help
expect_code route-project-sync-help 0 bash "$GOV" project sync --help
expect_code route-project-verify-help 0 bash "$GOV" project verify --help
expect_code project-status-missing-target 2 bash "$GOV" project status
expect_code project-upgrade-help 0 bash "$GOV" project upgrade --help
expect_code route-verify-doctor-help 0 bash "$GOV" verify doctor --help

fake_home="$TEST_ROOT/fake-home"
mkdir -p "$fake_home"
dist_ok=0
case "$(uname -s)" in
  MINGW*|MSYS*)
    fake_win_home="$(cygpath -w "$fake_home")"
    if env -u CLAUDE_CONFIG_DIR -u PI_CODING_AGENT_DIR -u XDG_CONFIG_HOME -u OPENCODE_CONFIG_DIR \
      -u DSH_HOME -u WORKBUDDY_CONFIG_DIR -u ZCODE_HOME -u AGENTS_GOVERNANCE_ALLOW_EXTERNAL_TARGETS \
      HOME="$fake_home" USERPROFILE="$fake_win_home" \
      bash "$GOV" distribute --list-targets >"$TEST_ROOT/dist-targets.out" 2>&1 &&
      grep -q 'AGENTS.md' "$TEST_ROOT/dist-targets.out"; then
      dist_ok=1
    fi
    ;;
  *)
    if env -u CLAUDE_CONFIG_DIR -u PI_CODING_AGENT_DIR -u XDG_CONFIG_HOME -u OPENCODE_CONFIG_DIR \
      -u DSH_HOME -u WORKBUDDY_CONFIG_DIR -u ZCODE_HOME -u AGENTS_GOVERNANCE_ALLOW_EXTERNAL_TARGETS \
      HOME="$fake_home" \
      bash "$GOV" distribute --list-targets >"$TEST_ROOT/dist-targets.out" 2>&1 &&
      grep -q 'AGENTS.md' "$TEST_ROOT/dist-targets.out"; then
      dist_ok=1
    fi
    ;;
esac
if [[ "$dist_ok" == 1 ]]; then
  pass route-distribute-list-targets
else
  fail route-distribute-list-targets
  cat "$TEST_ROOT/dist-targets.out" >&2 || true
fi

dry_dir="$TEST_ROOT/dry-project"
if bash "$GOV" project init --target "$dry_dir" --dry-run >"$TEST_ROOT/dry-init.out" 2>&1 &&
  [[ ! -e "$dry_dir" ]]; then
  pass route-project-init-dry-run
else
  fail route-project-init-dry-run
  cat "$TEST_ROOT/dry-init.out" >&2 || true
fi

# 5. install 参数展开回归：bash 3.2 + set -u 下空数组 "${deploy_args[@]}" 曾报 unbound variable。
#    用隔离 fixture + stub deploy.py 记录实际收到的参数，不触碰真实 HOME。
fixture="$TEST_ROOT/gov-install-fixture"
mkdir -p "$fixture/scripts/internal" "$fixture/templates/project/kit/scripts/governance"
cp "$GOV" "$fixture/scripts/gov"
cp -R "$ROOT_DIR/bin" "$fixture/bin"
cp "$ROOT_DIR/templates/project/kit/scripts/governance/_python.sh" \
  "$fixture/templates/project/kit/scripts/governance/_python.sh"
cat >"$fixture/scripts/internal/deploy.py" <<'STUB'
import os
import sys
from pathlib import Path

out = os.environ.get("GOV_TEST_ARGS_OUT", "")
if out:
    Path(out).write_text("\n".join(sys.argv[1:]), encoding="utf-8")
STUB

args_out="$TEST_ROOT/install-with-args-args.out"
if GOV_TEST_ARGS_OUT="$args_out" bash "$fixture/scripts/gov" install --mode team --overwrite-all \
    >"$TEST_ROOT/install-with-args.out" 2>&1 &&
  [[ "$(cat "$args_out")" == $'--mode\nteam\n--overwrite-all' ]]; then
  pass install-with-args
else
  fail install-with-args
  cat "$TEST_ROOT/install-with-args.out" >&2 || true
fi

# 6. 稳定命令入口：隔离 HOME 下安装、PATH 幂等、安装记录优先于旧 bootstrap 目录。
launcher_home="$TEST_ROOT/launcher-home"
mkdir -p "$launcher_home"
if AGENTS_GOVERNANCE_TEST_HOME="$launcher_home" SHELL=/bin/zsh \
    bash "$ROOT_DIR/scripts/internal/install-gov-launcher.sh" >/dev/null 2>&1 &&
  [[ -f "$launcher_home/.local/bin/gov" ]] &&
  grep -q '\.local/bin' "$launcher_home/.zshrc"; then
  pass launcher-install
else
  fail launcher-install
fi

profile_lines="$(wc -l <"$launcher_home/.zshrc" | tr -d '[:space:]')"
if AGENTS_GOVERNANCE_TEST_HOME="$launcher_home" SHELL=/bin/zsh \
    bash "$ROOT_DIR/scripts/internal/install-gov-launcher.sh" >/dev/null 2>&1 &&
  [[ "$(wc -l <"$launcher_home/.zshrc" | tr -d '[:space:]')" == "$profile_lines" ]]; then
  pass launcher-path-idempotent
else
  fail launcher-path-idempotent
fi

mkdir -p "$launcher_home/.local/share/agents-governance/bootstrap/repo/scripts" \
  "$launcher_home/.local/state/agents-governance"
printf '#!/usr/bin/env bash\nprintf old\n' >"$launcher_home/.local/share/agents-governance/bootstrap/repo/scripts/gov"
printf '{"repo":"%s"}\n' "$ROOT_DIR" >"$launcher_home/.local/state/agents-governance/installation.json"
launcher_out="$(AGENTS_GOVERNANCE_TEST_HOME="$launcher_home" bash "$ROOT_DIR/scripts/internal/gov-launcher.sh" --update --help 2>&1)"
if [[ "$launcher_out" == *'gov update'* ]]; then
  pass launcher-repo-precedence
else
  fail launcher-repo-precedence "$launcher_out"
fi

node_repo="$TEST_ROOT/node-only-repo"
mkdir -p "$node_repo/bin"
printf '#!/usr/bin/env node\nconsole.log("NODE_GOV_OK")\n' >"$node_repo/bin/gov.js"
node_launcher_out="$(AGENTS_GOVERNANCE_REPO="$node_repo" \
  bash "$ROOT_DIR/scripts/internal/gov-launcher.sh" 2>&1)"
if [[ "$node_launcher_out" == *'NODE_GOV_OK'* ]]; then
  pass launcher-node-entry
else
  fail launcher-node-entry "$node_launcher_out"
fi

if (( failures > 0 )); then
  printf '%d gov CLI check(s) failed.\n' "$failures" >&2
  exit 1
fi
printf 'All gov CLI checks passed.\n'

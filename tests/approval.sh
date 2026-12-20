#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
source "$root/templates/project/kit/scripts/governance/_python.sh"
"$(resolve_gov_python)" -B "$root/tests/approval.py"

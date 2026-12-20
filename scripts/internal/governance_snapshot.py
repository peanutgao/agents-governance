"""Render project governance snapshots and check their embedded content digest."""

import argparse
import hashlib
import json
import re
from pathlib import Path

# Keep the original digest input so uncommitted snapshots from older versions remain verifiable.
HASH_SEED = b"416fd18874c6a253af427226a890c03d0b35da8c2d33ceaec46be376de67ef1d"
HEADER = b"> baseline-content-sha256: "
HASH_FIELD = re.compile(rb"^> baseline-content-sha256: (.*)$", re.MULTILINE)


def digest(data: bytes) -> bytes:
    normalized = HASH_FIELD.sub(HEADER + HASH_SEED, data)
    return hashlib.sha256(normalized).hexdigest().encode("ascii")


def render(template: Path, version: str) -> bytes:
    data = template.read_bytes().replace(b"\r\n", b"\n")
    if HASH_FIELD.findall(data) != [b"__BASELINE_HASH__"] or b"__BASELINE_VERSION__" not in data:
        raise ValueError("AI-GOVERNANCE.md 模板需要版本占位符和唯一的哈希占位行。")
    data = data.replace(b"__BASELINE_VERSION__", version.encode("ascii"))
    result = HASH_FIELD.sub(HEADER + digest(data), data)
    if b"__BASELINE_" in result:
        raise ValueError("AI-GOVERNANCE.md 渲染后仍残留占位符。")
    return result


TEAM_FILES = ("scripts/governance/approval.py", ".github/workflows/approval.yml",
              ".github/workflows/release-approval.yml", "docs/approval.md")


def personal_entry():
    return (Path(__file__).resolve().parents[2] / "templates/project/personal.md").read_bytes().replace(b"\r\n", b"\n")


def unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("治理配置含重复键")
    return obj


def project_kind(root):
    config = root / "governance.config.json"
    if config.is_symlink():
        raise ValueError("拒绝符号链接配置")
    if not config.exists():
        return "legacy"
    data = json.loads(config.read_bytes(), object_pairs_hook=unique)
    gov = data.get("governance") if isinstance(data, dict) else None
    if not isinstance(gov, dict) or gov.get("mode") not in ("personal", "team"):
        raise ValueError("缺少有效治理模式，先检查原项目配置")
    if gov["mode"] == "team":
        return "team"
    if set(gov) - {"mode", "commitCheck", "guardrails", "metrics"}:
        return "legacy-personal"
    return "personal"


def sync_kind(root):
    entry = root / "AI-GOVERNANCE.md"
    if root.is_symlink() or entry.is_symlink():
        raise ValueError("拒绝符号链接入口")
    kind = project_kind(root)
    if kind == "legacy-personal":
        raise ValueError("旧个人项目须按原规则单独迁移，不能用同步改变审批权限")
    if kind == "personal":
        if not entry.is_file() or entry.read_bytes().replace(b"\r\n", b"\n") != personal_entry():
            raise ValueError("个人项目入口缺失或不匹配，禁止自动覆盖或降级")
    elif entry.is_file() and entry.read_bytes().startswith("# 个人项目治理入口".encode()):
        raise ValueError("入口与模式不符，请完成模式迁移")
    return kind


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("path", type=Path)
    parser.add_argument("--render", nargs=2, metavar=("VERSION", "OUTPUT"))
    parser.add_argument("--kind", action="store_true")
    args = parser.parse_args()
    if args.kind:
        print(sync_kind(args.path))
        return
    if args.render:
        version, output = args.render
        Path(output).write_bytes(render(args.path, version))
    else:
        data = args.path.read_bytes()
        if HASH_FIELD.findall(data) != [digest(data)]:
            raise SystemExit(1)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as exc:
        raise SystemExit(str(exc))

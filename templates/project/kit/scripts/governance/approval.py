"""Approval policy. Never execute a proposed command or treat a local receipt as authority."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from urllib import request, parse


CONFIG = "governance.config.json"
CHECK = "Approval policy"
GATE = re.compile(r"(^|/)(\.github|\.githooks|\.claude|scripts/governance)(/|$)|(^|/)(AGENTS\.md|CLAUDE\.md|AI-GOVERNANCE\.md|governance\.[^/]+|verify\.sh|check-architecture\.mjs)$", re.I)
SQL = re.compile(r"(^|/)(migrations?|db/changelog)/", re.I)
SENSITIVE = re.compile(r"(^|/)(auth|security|permissions?|payments?|config|api|contracts|specs|deploy(ment)?|release|infra)(/|$)|\.(sql|tf)$|(^|/)(package(-lock)?\.json|pom\.xml|go\.mod|Podfile|Package\.swift|build\.gradle(\.kts)?|Cargo\.toml|pyproject\.toml)$", re.I)
DANGER = re.compile(rb"\b(drop|truncate|delete|rename|modify|change|update|replace|grant|revoke)\b", re.I)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def policy(mode):
    require(mode in ("personal", "team"), "Unknown governance mode")
    team = mode == "team"
    return dict(
        mode=mode,
        approval=dict(requiredReviewers=int(team), allowSelfApproval=not team,
                      requireCodeowners=team, method="pull-request" if team else "session",
                      audit="github" if team else "local"),
        riskPolicy=dict(zip(("R0", "R1", "R2", "R3"),
                            ("branch-policy", "pull-request", "codeowner-review", "multiple-reviewers")
                            if team else ("automatic", "automatic", "explicit-authorization", "dedicated-confirmation"))),
        deployment=dict(development="automatic", staging="pipeline" if team else "explicit-authorization",
                        production="environment-approval" if team else "explicit-authorization",
                        requireRollback=True, requireHealthCheck=True, requireArtifactChecksum=True))


def unique(pairs):
    obj = {}
    for key, value in pairs:
        require(key not in obj, "Duplicate JSON key")
        obj[key] = value
    return obj


def validate(raw):
    cfg = json.loads(raw, object_pairs_hook=unique)
    require(isinstance(cfg, dict) and isinstance(cfg.get("governance"), dict), "Missing governance")
    gov = cfg["governance"]
    expected = policy(gov.get("mode"))
    if gov["mode"] == "personal" and not (set(gov) - {"mode", "commitCheck", "guardrails", "metrics"}):
        return {**gov, **expected}
    require(isinstance(gov.get("approval"), dict), "Missing approval")
    count = gov["approval"].get("requiredReviewers")
    require(type(count) is int and (1 <= count <= 6 if gov["mode"] == "team" else count == 0),
            "Invalid reviewer count")
    expected["approval"]["requiredReviewers"] = count
    for key in expected:
        require(json.dumps(expected[key], sort_keys=True) == json.dumps(gov.get(key), sort_keys=True),
                "Missing or conflicting governance." + key)
    return gov


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL)


def blob(ref, path):
    return git("show", ref + ":" + path)


def revision(value):
    return git("rev-parse", "--verify", "--end-of-options", value + "^{commit}").decode().strip()


def paths(*args):
    return set(filter(None, git(*args).decode().split("\0")))


def classify(path, existing, content):
    if GATE.search(path):
        return 3
    if SQL.search(path):
        require(not existing, "Published migration changed or removed: " + repr(path))
        return 3 if DANGER.search(content) or not path.endswith(".sql") else 2
    if path.endswith(".sql") and DANGER.search(content):
        return 3
    return 2 if SENSITIVE.search(path) else 1


def assess(base, head=None):
    gov = validate(blob(base, CONFIG))
    if head:
        # Comparing divergent tips would misclassify unrelated base changes as deletions.
        require(git("merge-base", base, head).decode().strip() == base, "Update branch before review")
    current = blob(head, CONFIG) if head else Path(CONFIG).read_bytes()
    proposed = validate(current)
    require(not (gov["mode"] == "team" and proposed["mode"] != "team"),
            "Team governance cannot be downgraded by a candidate change")
    names = paths("diff", "--no-renames", "--name-only", "-z", base, *([head] if head else []), "--")
    if not head:
        names |= paths("ls-files", "--others", "--exclude-standard", "-z")
        names |= paths("diff", "--cached", "--no-renames", "--name-only", "-z", base, "--")
    old = paths("ls-tree", "-rz", "--name-only", base)
    present = paths("ls-tree", "-rz", "--name-only", head) if head else None
    level = 0
    for path in names:
        content = b""
        if SQL.search(path) or path.endswith(".sql"):
            if head and path in present:
                content = blob(head, path)
            elif not head and Path(path).is_file():
                require(not Path(path).is_symlink(), "Symlinked migration")
                content = Path(path).read_bytes()
        level = max(level, classify(path, path in old, content))
    if head and (gov != proposed or ".github/CODEOWNERS" in names):
        require(all(GATE.search(p) or p.startswith("docs/") for p in names),
                "Separate approval changes from business changes")
    return gov, proposed, level, sorted(names)


def verify_restore(base, filename, checksum):
    path = Path(filename)
    # Windows may expose the current directory through a short (8.3) alias.
    root = Path.cwd().resolve(strict=True)
    require(SQL.search(path.as_posix()) and path.suffix == ".sql" and not path.anchor
            and ".." not in path.parts and path.resolve(strict=True) == root / path,
            "Invalid migration path")
    data = blob(base, path.as_posix())
    require(data == blob("HEAD", path.as_posix()) and hashlib.sha256(data).hexdigest() == checksum,
            "Published bytes do not match HEAD and verified release digest")
    require(not git("diff", "--cached", "HEAD", "--", path.as_posix()), "Staged changes present")
    require(path.is_file(), "Missing regular migration file")
    print("R1 restore eligible" if path.read_bytes() != data else "Already matches release")


def approved(reviews, author, sha):
    states = {}
    for review in sorted(reviews, key=lambda r: r["id"]):
        user = review.get("user") or {}
        if user.get("type") != "User" or not user.get("login"):
            continue
        name = user["login"].lower()
        if name == author.lower() or review["state"] in ("COMMENTED", "PENDING"):
            continue
        states[name] = review["state"] == "APPROVED" and review["commit_id"] == sha
    return {name for name, ok in states.items() if ok}


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Unexpected API redirect")


def api(path):
    repo = os.environ["GITHUB_REPOSITORY"]
    require(re.fullmatch(r"[\w.-]+/[\w.-]+", repo), "Invalid repository")
    req = request.Request("https://api.github.com/repos/" + repo + "/" + path,
                          headers={"Authorization": "Bearer " + os.environ["GITHUB_TOKEN"],
                                   "Accept": "application/vnd.github+json"})
    with request.build_opener(NoRedirect).open(req, timeout=20) as response:
        return json.load(response)


def review(gov, level, number, base, head):
    if gov["mode"] != "team":
        return
    path = "pulls/" + str(number)
    pr = api(path)
    require(pr["state"] == "open" and pr["head"]["sha"] == head and pr["base"]["sha"] == base,
            "Stale pull request")
    owners = blob(base, ".github/CODEOWNERS").decode()
    require("@team-leads" not in owners and any(l.strip() and not l.lstrip().startswith("#") and "@" in l
                                              for l in owners.splitlines()), "Configure real CODEOWNERS")
    reviews = []
    for page in range(1, 101):
        batch = api(f"{path}/reviews?per_page=100&page={page}")
        reviews.extend(batch)
        if len(batch) < 100:
            break
    else:
        raise ValueError("Review pagination limit")
    needed = max(gov["approval"]["requiredReviewers"], 2 if level == 3 else 1)
    voters = approved(reviews, pr["user"]["login"], head)
    if level == 3:
        voters = {name for name in voters if api("collaborators/" + parse.quote(name, safe="") +
                  "/permission")["permission"] in ("write", "admin", "maintain")}
    require(len(voters) >= needed, f"Need {needed} current non-author approvals")
    require(api(path)["head"]["sha"] == head, "Pull request head changed")
    print("Review count met. Native CODEOWNERS and branch protection remain required.")


def protection(gov, branch, environment):
    require(gov["mode"] == "team", "Remote protection audit requires team mode")
    data = api("branches/" + parse.quote(branch, safe="") + "/protection")
    rules = data["required_pull_request_reviews"]
    checks = data["required_status_checks"]
    require(rules["dismiss_stale_reviews"] and rules["require_code_owner_reviews"]
            and rules["required_approving_review_count"] >= gov["approval"]["requiredReviewers"]
            and not any(rules.get("bypass_pull_request_allowances", {}).values())
            and not data.get("allow_force_pushes", {}).get("enabled", False)
            and not data.get("allow_deletions", {}).get("enabled", False)
            and data["enforce_admins"]["enabled"] and checks["strict"]
            and {CHECK, "Spec Sync & Commit Attribution", "Security Scan", "Project V1"} <= set(checks["contexts"]),
            "Missing branch protection or required checks")
    env = api("environments/" + parse.quote(environment, safe=""))
    require(any(rule["type"] == "required_reviewers" and rule.get("reviewers")
                and rule.get("prevent_self_review") for rule in env["protection_rules"]),
            "Missing independent environment approval")
    require((env.get("deployment_branch_policy") or {}).get("protected_branches"),
            "Restrict deployments to protected branches")
    print("Branch and environment controls verified")


def authorize(gov, level, args, base, names):
    require(gov["mode"] == "personal", "Team authorization requires pull request review")
    require(level >= 2, "No additional authorization required")
    require(sys.stdin.isatty() and sys.stdout.isatty(), "Interactive owner confirmation required")
    require(re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", args.target), "Use a non-sensitive target alias")
    if args.action == "deploy" or args.artifact is not None:
        require(re.fullmatch("[0-9a-f]{64}", args.artifact or ""), "Artifact SHA-256 required")
    print("Scope:", args.action, args.target, args.artifact or "", base, "R" + str(level))
    print(json.dumps(names, ensure_ascii=False))
    prompt = "Confirm " + args.target if level == 2 else "Confirm R3 " + args.target
    require(input(f"Owner only. Type {prompt!r} to record this decision: ") == prompt, "Cancelled")
    write_event(args, base, names, level, "confirmed")


def write_event(args, base, names, level, result):
    folder = Path.home().resolve() / ".local/share/agent-governance/approvals"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(folder.resolve() == folder and (os.name == "nt" or not folder.stat().st_mode & 0o077), "Private audit directory required")
    record = dict(time=datetime.now(timezone.utc).isoformat(), method="interactive" if result == "confirmed" else "operator-report", base=base,
                  project=hashlib.sha256(os.fsencode(Path.cwd())).hexdigest(), action=args.action,
                  target=args.target, artifact=args.artifact, risk=level, files=len(names),
                  scope=hashlib.sha256(json.dumps(names).encode()).hexdigest(), result=result)
    with tempfile.NamedTemporaryFile("w", dir=folder, suffix=".json", delete=False) as stream:
        json.dump(record, stream)
        stream.flush()
        os.fsync(stream.fileno())
    print("Audit entry (not permission):", stream.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("validate")
    sub.add_parser("plan")
    restore = sub.add_parser("check-restore")
    restore.add_argument("release")
    restore.add_argument("file")
    restore.add_argument("sha256")
    local = sub.add_parser("confirm")
    local.add_argument("action", choices=["edit", "deploy", "data-change", "policy"])
    local.add_argument("target")
    local.add_argument("--artifact")
    outcome = sub.add_parser("outcome", help="Append a non-authorizing execution and validation report")
    outcome.add_argument("action", choices=["edit", "deploy", "data-change", "policy"])
    outcome.add_argument("target")
    outcome.add_argument("--artifact")
    outcome.add_argument("--execution", choices=["passed", "failed", "aborted"], required=True)
    outcome.add_argument("--verification", choices=["passed", "failed", "not-run"], required=True)
    outcome.add_argument("--rollback", choices=["passed", "failed", "not-needed", "not-run"], required=True)
    remote = sub.add_parser("audit-remote")
    remote.add_argument("branch")
    remote.add_argument("--environment", default="production")
    ci = sub.add_parser("review")
    ci.add_argument("number", type=int)
    ci.add_argument("base")
    ci.add_argument("head")
    args = parser.parse_args()
    os.chdir(args.repo)
    if args.command == "validate":
        print(validate(Path(CONFIG).read_bytes())["mode"])
        return
    require(not git("rev-parse", "--show-prefix").strip(), "Run from repository root")
    if args.command == "check-restore":
        verify_restore(revision(args.release), args.file, args.sha256)
        return
    if args.command == "review":
        base, head = revision(args.base), revision(args.head)
        require(base == args.base and head == args.head, "Use full commit IDs")
        gov, proposed, level, names = assess(base, head)
        review(gov, level, args.number, base, head)
    elif args.command == "audit-remote":
        ref = "refs/remotes/origin/" + args.branch
        base = revision(ref)
        require(api("branches/" + parse.quote(args.branch, safe=""))["commit"]["sha"] == base,
                "Refresh remote tracking branch")
        protection(validate(blob(base, CONFIG)), args.branch, args.environment)
        return
    else:
        base = revision("refs/remotes/origin/HEAD")
        require(git("merge-base", base, "HEAD").decode().strip() == base, "Update local branch first")
        gov, proposed, level, names = assess(base)
        if args.command == "outcome":
            require(gov["mode"] == "personal", "Use protected workflow logs in team mode")
            require(re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", args.target), "Use a non-sensitive alias")
            require((not args.artifact and args.action != "deploy") or re.fullmatch("[0-9a-f]{64}", args.artifact or ""),
                    "Invalid artifact digest")
            write_event(args, base, names, max(level, 3 if args.action in ("policy", "data-change") else 2),
                        dict(execution=args.execution, verification=args.verification, rollback=args.rollback))
            return
        if args.command == "confirm":
            require(gov == proposed or args.action == "policy", "Review policy changes separately")
            level = max(level, 3 if args.action in ("policy", "data-change") else 2)
            authorize(gov, level, args, base, names)
            return
    print(json.dumps(dict(mode=gov["mode"], risk=f"R{level}", files=len(names),
                          requirement=gov["riskPolicy"][f"R{level}"])))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, OSError, KeyError, EOFError, subprocess.CalledProcessError) as exc:
        sys.exit("Approval check failed: " + (str(exc) if type(exc) is ValueError else type(exc).__name__))

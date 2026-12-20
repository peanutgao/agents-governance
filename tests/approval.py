import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

kit = Path(__file__).resolve().parents[1] / "templates/project/kit"
spec = importlib.util.spec_from_file_location("rules", kit / "scripts/governance/approval.py")
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)


class Policy(unittest.TestCase):
    def test_project_risk_and_restore(self):
        for mode in ("personal", "team"):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                def run(*args, ok=True):
                    proc = a.subprocess.run(args, cwd=root, capture_output=True, encoding="utf-8", errors="replace",
                                            env=dict(os.environ, PYTHONUTF8="1"))
                    self.assertEqual(proc.returncode == 0, ok, proc.stderr)
                    return proc.stdout

                def check(*args, ok=True):
                    tool = (kit if mode == "personal" else root) / "scripts/governance/approval.py"
                    return run(a.sys.executable, "-I", str(tool),
                               *args, ok=ok)
                run(a.sys.executable, str(kit.parents[2] / "scripts/internal/init_project_governance.py"),
                    "--target", tmp, "--project-name", "Fixture", "--mode", mode)
                self.assertEqual(check("validate").strip(), mode)
                for name in ["docs/approval.md", ".github/workflows/approval.yml",
                             ".github/workflows/release-approval.yml", "scripts/governance/approval.py"]:
                    self.assertEqual((root / name).is_file(), mode == "team", name)
                entry = (root / "AI-GOVERNANCE.md").read_text(encoding="utf-8")
                workflow = (root / ".github/workflows/ai-governance.yml").read_text(encoding="utf-8")
                self.assertEqual("baseline-version:" in entry, mode == "team")
                self.assertEqual("approval.py validate" in workflow, mode == "team")
                self.assertIn("verify.sh check-v1", workflow)
                self.assertIn("run-ci-gate.sh", workflow)
                if mode == "personal":
                    self.assertEqual(json.loads((root / "governance.config.json").read_bytes())["governance"],
                                     {"mode": "personal"})
                run("git", "init", "-q")
                migration = root / "db/migration/V1.sql"
                migration.parent.mkdir(parents=True)
                migration.write_text("CREATE TABLE a (id INT);")
                run("git", "add", ".")
                run("git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                    "-c", "commit.gpgsign=false", "commit", "-qm", "test fixture")
                run("git", "update-ref", "refs/remotes/origin/HEAD", "HEAD")
                self.assertEqual(json.loads(check("plan"))["risk"], "R0")
                (root / "home.txt").write_text("x")
                self.assertEqual(json.loads(check("plan"))["risk"], "R1")
                added = migration.with_name("V2.sql")
                added.write_text("CREATE TABLE b (id INT);")
                self.assertEqual(json.loads(check("plan"))["risk"], "R2")
                added.write_text("drop table b;")
                self.assertEqual(json.loads(check("plan"))["risk"], "R3")
                digest = a.hashlib.sha256(migration.read_bytes()).hexdigest()
                migration.write_text("another")
                check("plan", ok=False)
                self.assertIn("R1 restore eligible", check("check-restore", "HEAD", "db/migration/V1.sql", digest))
                check("check-restore", "HEAD", "db/migration/V1.sql", "0" * 64, ok=False)
                check("check-restore", "HEAD", "db/../db/migration/V1.sql", digest, ok=False)
                check("check-restore", "HEAD", str(migration), digest, ok=False)
                if os.name == "nt":
                    self.assertIn("R1 restore eligible", check("check-restore", "HEAD", str(migration.relative_to(root)), digest))
                else:
                    original = migration.with_name("original.sql")
                    migration.rename(original)
                    migration.symlink_to(original)
                    check("check-restore", "HEAD", "db/migration/V1.sql", digest, ok=False)

    def test_profiles(self):
        for mode in ("personal", "team"):
            config = dict(governance=a.policy(mode))
            self.assertEqual(mode, a.validate(json.dumps(config))["mode"])
            for field in ("approval", "riskPolicy", "deployment"):
                with self.assertRaises(ValueError):
                    a.validate(json.dumps({"governance": dict(config["governance"], **{field: {}})}))
        with self.assertRaises(ValueError):
            a.validate('{"governance":{},"governance":{}}')
        for field, value in [("allowSelfApproval", True), ("requiredReviewers", 0),
                             ("requiredReviewers", True), ("requireCodeowners", False)]:
            config = a.policy("team")
            config["approval"][field] = value
            with self.assertRaises(ValueError):
                a.validate(json.dumps(dict(governance=config)))

    def test_risks(self):
        self.assertEqual(1, a.classify("src/home.ts", True, b""))
        self.assertEqual(2, a.classify("src/security/Login.java", True, b""))
        self.assertEqual(2, a.classify("db/migration/V2.sql", False, b"CREATE TABLE a"))
        self.assertEqual(3, a.classify("db/migration/V2.sql", False, b"DROP TABLE a"))
        self.assertEqual(3, a.classify(".github/workflows/approval.yml", True, b""))
        with self.assertRaises(ValueError):
            a.classify("db/migration/V1.sql", True, b"")

    def test_votes(self):
        def vote(n, login, state="APPROVED", sha="new", kind="User"):
            return dict(id=n, user=dict(login=login, type=kind), state=state, commit_id=sha)
        rows = [vote(1, "Alice"), vote(2, "Bob"), vote(3, "bob"), vote(4, "Carol", sha="old"),
                vote(5, "d"), vote(6, "d", "DISMISSED"), vote(7, "e", kind="Bot"),
                vote(8, "f"), vote(9, "f", "CHANGES_REQUESTED"), vote(10, "Bob", "COMMENTED")]
        self.assertEqual({"bob"}, a.approved(rows[::-1], "alice", "new"))
        pr = dict(head=dict(sha="new"), base=dict(sha="base"), user=dict(login="Alice"), state="open")

        def get(path):
            if "reviews?" in path:
                return rows
            if "permission" in path:
                return {"permission": "write"}
            return pr
        with patch.object(a, "api", get), patch.object(a, "blob", return_value=b"* @owner"):
            a.review(a.policy("team"), 2, 1, "base", "new")
            with self.assertRaises(ValueError):
                a.review(a.policy("team"), 3, 1, "base", "new")
            rows.append(vote(11, "Carol"))
            a.review(a.policy("team"), 3, 1, "base", "new")
            pr["head"]["sha"] = "another"
            with self.assertRaises(ValueError):
                a.review(a.policy("team"), 3, 1, "base", "new")

    def test_remote_audit(self):
        rules = dict(dismiss_stale_reviews=True, require_code_owner_reviews=True,
                     required_approving_review_count=1)
        branch = dict(required_pull_request_reviews=rules, enforce_admins=dict(enabled=True),
                      required_status_checks=dict(strict=True, contexts=[a.CHECK, "Spec Sync & Commit Attribution", "Project V1", "Security Scan"]))
        env = dict(protection_rules=[dict(type="required_reviewers", reviewers=[1], prevent_self_review=True)],
                   deployment_branch_policy=dict(protected_branches=True))
        with patch.object(a, "api", lambda p: branch if p.startswith("branches") else env):
            a.protection(a.policy("team"), "main", "production")
            for key in ("allow_force_pushes", "allow_deletions"):
                branch[key] = dict(enabled=True)
                with self.assertRaises(ValueError):
                    a.protection(a.policy("team"), "main", "production")
                del branch[key]
            env["protection_rules"][0]["prevent_self_review"] = False
            with self.assertRaises(ValueError):
                a.protection(a.policy("team"), "main", "production")
            env["protection_rules"][0]["prevent_self_review"] = True
            rules["dismiss_stale_reviews"] = False
            with self.assertRaises(ValueError):
                a.protection(a.policy("team"), "main", "production")

    def test_personal_audit(self):
        args = a.argparse.Namespace(action="edit", target="server", artifact=None)
        with tempfile.TemporaryDirectory() as tmp, patch.object(a.Path, "home", return_value=Path(tmp)), \
                patch.object(a.sys.stdin, "isatty", return_value=True), patch.object(a.sys.stdout, "isatty", return_value=True), \
                patch("builtins.input", return_value="Confirm server"):
            a.authorize(a.policy("personal"), 2, args, "base", ["sample"])
            for mode, level in [("team", 2), ("personal", 3)]:
                with self.assertRaises(ValueError):
                    a.authorize(a.policy(mode), level, args, "base", ["sample"])
            files = list(Path(tmp).rglob("*.json"))
            self.assertEqual(len(files), 1)
            self.assertNotIn("sample", files[0].read_text())
            a.write_event(args, "base", ["sample"], 2,
                          dict(execution="failed", verification="failed", rollback="passed"))
            reports = [json.loads(f.read_text()) for f in Path(tmp).rglob("*.json")]
            reported = [r for r in reports if r["method"] == "operator-report"]
            self.assertEqual(reported[0]["result"]["rollback"], "passed")
            if os.name == "posix":
                self.assertEqual(0, files[0].stat().st_mode & 0o077)


if __name__ == "__main__":
    unittest.main()

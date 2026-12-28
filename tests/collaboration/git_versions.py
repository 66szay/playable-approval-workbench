"""Test offline registration and paired Git transactions in disposable projects."""

import hashlib
import json
import os
import subprocess
import sys
import unittest
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory

TOOL = Path(__file__).resolve().parents[2] / "scripts/project_versions.py"
DELIVERY = TOOL.parents[1] / "src/skills/playable-workbench-dev/scripts/delivery.py"
ENTRY = "build/html-preview/演示 [1].html"
SOURCE = "src/玩法.ts"


class GitVersions(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        home = Path(scratch.name).resolve()
        self.root = home / "试玩 工程"
        self.root.mkdir()
        self.manifest = self.root / ".workbench/project.json"
        config = home / ".gitconfig"
        config.write_text(
            "[user]\nname = Workbench Test\nemail = test@example.org\n"
            "[core]\nautocrlf = false\nhooksPath = .git/hooks\n[commit]\ngpgSign = false\n",
            encoding="utf-8",
        )
        self.env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
        self.env.update(HOME=str(home), XDG_CONFIG_HOME=str(home), GIT_CONFIG_GLOBAL=str(config),
                        GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0")
        self.initial = self.cli("init", "--name", "测试", "--engine", "html")
        self.assertFalse((self.root / ".git").exists())
        self.assertNotIn("gitPending", self.initial)

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content.encode("utf-8"))
        return path

    def invoke(self, *args, fail=None, payload=None):
        result = subprocess.run(
            args, cwd=self.root, env=self.env, capture_output=True, encoding="utf-8", timeout=240,
            input=json.dumps(payload) if payload is not None else None,
        )
        if fail:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(fail, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def git(self, *args):
        return self.invoke("git", "--literal-pathspecs", *args)

    def cli(self, *args, fail=None, payload=None):
        raw = self.invoke(sys.executable, "-B", "-X", "utf8", TOOL, "--project", ".", *args,
                          fail=fail, payload=payload)
        return json.loads(raw) if not fail else None

    def register(self, title="初版", parent="root"):
        version = self.cli("register", ENTRY, "--title", title, "--parent", parent)
        self.assertNotIn("gitCommit", version)
        return version

    def companion(self, *, init=False, link_ids=None, append=False, fail=None):
        previous = self.manifest.read_bytes()
        doc = json.loads(previous)
        doc["generation"] += 1
        request = dict(id=doc["id"], doc=doc, stamp=hashlib.sha256(previous).hexdigest(), init=init)
        if link_ids is not None:
            request["linkIds"] = link_ids
        if append:
            data = (self.root / ENTRY).read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            target = self.root / ".workbench/objects" / digest
            target.parent.mkdir(exist_ok=True)
            target.write_bytes(data)
            doc["current"] = str(uuid.uuid4())
            item = dict(id=doc["current"], name=Path(ENTRY).name, paths=[ENTRY], sha256=digest,
                        size=len(data), inputs=[], spec="")
            doc["versions"].append(dict(id=str(uuid.uuid4()), title="工作台保存", parentId=None, origin="root",
                                        branch="主线", kind="edit", seq=len(doc["versions"]) + 1, packages=[item],
                                        at=doc["updatedAt"], note="", source="", author=""))
        result = self.cli("git-save", payload=request, fail=fail)
        saved = self.manifest.read_bytes()
        if fail:
            self.assertEqual(saved, previous)
            return
        self.assertEqual(result["stamp"], hashlib.sha256(saved).hexdigest())
        return json.loads(saved)["versions"]

    def test_standalone_commands_leave_existing_repository_untouched(self):
        self.git("init", "-q", "-b", "main")
        self.write(SOURCE, "one()")
        self.git("add", "--", SOURCE)
        self.git("commit", "-qm", "准备")
        self.write(SOURCE, "staged()")
        self.git("add", "--", SOURCE)
        self.write(SOURCE, "worktree()")

        def git_state():
            return {p: p.read_bytes() for p in (self.root / ".git").rglob("*") if p.is_file()}

        before = git_state()
        # Include both an old marker and an existing link. Neither implies
        # that an editor is currently connected to this project.
        self.env["PATH"] = ""
        self.write(ENTRY, "<html>原件</html>")
        first = self.register()
        doc = json.loads(self.manifest.read_bytes())
        doc["gitPending"] = True
        doc["versions"][0]["gitCommit"] = "a" * 40
        self.manifest.write_text(json.dumps(doc), encoding="utf-8")
        self.write(ENTRY, "<html>保护</html>")
        protected = self.cli("protect", ENTRY)
        self.assertNotIn("gitCommit", protected)
        self.write(ENTRY, "<html>登记</html>")
        latest = self.register("登记", first["id"])
        self.assertEqual(self.cli("verify")["versions"], 3)
        self.assertEqual(self.cli("status")["versions"][0]["gitCommit"], "a" * 40)

        game = self.write(ENTRY, "<html>交付</html>")
        audit = self.write("build/验收/audit.json", json.dumps({
            "format": "playable-parameter-audit", "version": 1, "ok": True,
            "sha256": hashlib.sha256(game.read_bytes()).hexdigest(), "errors": [], "writableCount": 1,
            "groups": {"测试": 1}, "fields": [
                {"group": "测试", "label": "价格", "path": "price", "type": "integer", "default": 1, "value": 1},
            ],
        }))
        receipt = self.invoke(sys.executable, "-B", "-X", "utf8", DELIVERY, "finish", "--entry", ENTRY,
                              "--title", "交付", "--build", "fixture", "--audit", audit, "--source", SOURCE,
                              "--evidence", self.write("build/验收/说明.md", "fixture"),
                              "--register", "--parent", latest["id"])
        self.assertNotIn("gitCommit", json.loads(receipt)["current"])
        self.assertEqual(self.cli("verify")["versions"], 4)
        self.assertEqual(git_state(), before)

    def test_link_only_selected_unlinked_versions(self):
        self.write(ENTRY, "<html>离线一</html>")
        first = self.register()
        self.write(ENTRY, "<html>离线二</html>")
        second = self.register("离线二", "current")
        self.write(ENTRY, "<html>在线三</html>")
        third = self.register("在线三", "current")
        self.write(ENTRY, "<html>在线四</html>")
        last = self.register("在线四", "current")
        self.assertFalse((self.root / ".git").exists())
        targets = [third["id"], last["id"]]
        self.companion(link_ids=targets, fail="未找到原工程 Git 仓库")
        self.companion(init=True, link_ids=[third["id"], third["id"]], fail="重复")
        self.companion(init=True, link_ids=["unknown"], fail="不存在")
        self.assertFalse((self.root / ".git").exists())
        versions = self.companion(init=True, link_ids=targets)
        head = self.git("rev-parse", "HEAD")
        self.assertEqual(versions[:2], [first, second])
        self.assertEqual([v["gitCommit"] for v in versions[2:]], [head, head])
        self.assertEqual(self.companion(init=True), versions)
        self.companion(link_ids=targets, fail="已关联")
        self.assertEqual(self.git("rev-parse", "HEAD"), head)

    def test_initializing_existing_repository_only_links_current(self):
        self.git("init", "-q", "-b", "original")
        self.write(ENTRY, "<html>历史</html>")
        first = self.register()
        self.write(ENTRY, "<html>最新</html>")
        self.register("最新", "current")
        registered = self.companion(init=True)
        self.assertEqual(self.git("branch", "--show-current"), "original")
        self.assertEqual(registered[0], first)
        self.assertEqual(registered[1]["gitCommit"], self.git("rev-parse", "HEAD"))
        self.write(ENTRY, "<html>继续开发</html>")
        updated = self.companion(append=True)
        self.assertEqual(updated[:2], registered)
        self.assertEqual(updated[2]["gitCommit"], self.git("rev-parse", "HEAD"))
        self.assertEqual(registered[1]["gitCommit"], self.git("rev-parse", "HEAD^"))

    def test_register_and_protect(self):
        self.write(ENTRY, "<html>一</html>")
        self.write(SOURCE, "const score = 1;")
        obsolete = self.write("src/old.js", "old()")
        self.write(".gitignore", "/ignored/\n")
        for name in (".env.local", "private/token", "credentials.json", "id.pem", "ignored/log",
                     "build/验收/证据.json", "inbox/批注.json", "打包结果/渠道.zip"):
            self.write(name, "local")
        self.register("调整初始奖励")
        first, = self.companion(init=True)
        self.assertEqual(self.git("log", "-1", "--format=%H%n%s"), first["gitCommit"] + "\n调整初始奖励")
        self.assertEqual(set(self.git("ls-tree", "-rz", "--name-only", "HEAD").split("\0")[:-1]),
                         {ENTRY, SOURCE, ".gitignore", "src/old.js"})
        self.assertEqual(self.git("show", "HEAD:" + SOURCE), "const score = 1;")
        prior = self.manifest.read_bytes()
        self.write(SOURCE, "const score = 2;")
        self.assertEqual(self.cli("protect", ENTRY)["added"], 0)
        self.assertEqual(self.manifest.read_bytes(), prior)
        self.assertEqual(self.git("rev-parse", "HEAD"), first["gitCommit"])

        self.write(ENTRY, "<html>二</html>")
        self.write("src/new.ts", "export const bonus = 3;")
        obsolete.unlink()
        script = self.register("添加额外奖励", "current")
        second = self.companion(link_ids=[script["id"]])[-1]
        self.assertEqual(self.git("rev-parse", "HEAD", "HEAD^").splitlines(),
                         [second["gitCommit"], first["gitCommit"]])
        self.assertEqual(self.git("show", "HEAD:" + SOURCE), "const score = 2;")
        self.assertEqual(set(self.git("ls-tree", "-rz", "--name-only", "HEAD").split("\0")[:-1]),
                         {ENTRY, SOURCE, ".gitignore", "src/new.ts"})
        self.assertEqual(self.git("diff", "--name-only", "HEAD"), "")
        doc = json.loads(self.manifest.read_bytes())
        self.assertEqual(doc["versions"], [first, second])
        self.assertEqual(doc["current"], second["packages"][0]["id"])

    def test_reuse_preview_commit_before_source_only_change(self):
        self.git("init", "-q", "-b", "main")
        self.write(ENTRY, "<html>预览</html>")
        self.write(SOURCE, "start()")
        self.git("add", "--", ENTRY, SOURCE)
        self.git("commit", "-qm", "生成预览")
        self.write(SOURCE, "start() // 说明")
        self.git("commit", "-qam", "补充注释")
        head, preview = self.git("rev-parse", "HEAD", "HEAD^").splitlines()
        script = self.register()
        version, = self.companion(link_ids=[script["id"]])
        self.assertEqual(version["gitCommit"], preview)
        self.assertEqual(self.git("rev-parse", "HEAD"), head)
        self.assertEqual(json.loads(self.manifest.read_bytes())["versions"], [version])

    def test_staged_changes_and_failed_hook_preserve_index_and_manifest(self):
        self.git("init", "-q", "-b", "main")
        self.write(ENTRY, "<html>预览</html>")
        self.write(SOURCE, "start()")
        self.git("add", "--", SOURCE)
        self.git("commit", "-qm", "原始源码")
        head = self.git("rev-parse", "HEAD")
        manifest = self.manifest.read_bytes()
        index = self.root / ".git/index"

        def rejected(reason):
            before = index.read_bytes()
            self.companion(append=True, fail=reason)
            self.assertEqual(index.read_bytes(), before)
            self.assertEqual(self.manifest.read_bytes(), manifest)
            self.assertEqual(self.git("rev-parse", "HEAD"), head)
            self.assertFalse((self.root / ".git/index.lock").exists())
            self.assertFalse((self.root / ".workbench/.registering").exists())
            self.assertEqual((self.root / SOURCE).read_bytes(), b"worktree()")

        self.write(SOURCE, "staged()")
        self.git("add", "--", SOURCE)
        self.write(SOURCE, "worktree()")
        rejected("暂存")
        self.git("restore", "--staged", "--", SOURCE)
        hook = self.write(".git/hooks/pre-commit", "#!/bin/sh\necho hook-rejected >&2\nexit 1\n")
        hook.chmod(0o755)
        rejected("hook-rejected")

    def test_legacy_folder_does_not_touch_parent_repository(self):
        self.git("init", "-q", "-b", "main")
        parent = self.root
        self.write("parent.js", "pending()")
        self.git("add", "--", "parent.js")
        index = parent / ".git/index"
        before = index.read_bytes()
        self.root = parent / "旧工程"
        self.root.mkdir()
        self.cli("init", "--name", "旧工程")
        self.write(ENTRY, "<html>旧工程</html>")
        version = self.register()
        self.assertNotIn("gitCommit", version)
        self.assertFalse((self.root / ".git").exists())
        self.assertEqual(index.read_bytes(), before)
        self.assertEqual(self.git("for-each-ref", "refs/heads/"), "")


if __name__ == "__main__":
    unittest.main(verbosity=2)

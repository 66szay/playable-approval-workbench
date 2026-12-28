"""Exercise the downloadable skill in disposable directories, without a running workbench."""

import hashlib
import json
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]


def sha(data):
    return hashlib.sha256(data).hexdigest()


class DevelopmentDelivery(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve() / "试玩 工程"
        self.tools = self.root.parent / "playable-workbench-dev/scripts"
        with ZipFile(ROOT / "distribution/skills/playable-workbench-dev.zip") as z:
            z.extractall(self.root.parent)
        self.entry = "build/html-preview/演示.html"
        self.file = self.root / self.entry
        self.file.parent.mkdir(parents=True)
        self.old = b"<html>v1</html>"
        self.file.write_bytes(self.old)
        (self.root / "build.json").write_bytes(json.dumps({"entry": self.entry}).encode())
        (self.root / "game.js").write_bytes(b"const price = 5;")
        self.call("project_versions", "--project", ".", "init", "--name", "测试")
        self.base = self.call(
            "project_versions",
            "--project",
            ".",
            "register",
            self.entry,
            "--parent",
            "root",
            "--title",
            "初版",
        )
        self.candidate = b"<html>v2</html>"
        self.prepare()

    def call(self, tool, *args, fail=None):
        result = subprocess.run(
            [sys.executable, "-B", "-X", "utf8", self.tools / (tool + ".py"), *args],
            cwd=self.root,
            capture_output=True,
            encoding="utf-8",
            check=False,
        )
        if fail:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(fail, result.stderr)
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def prepare(self):
        digest = sha(self.candidate)
        self.qa = Path("build/验收") / digest[:12]
        (self.root / self.qa).mkdir(parents=True, exist_ok=True)
        (self.root / self.qa / "game.html").write_bytes(self.candidate)
        (self.root / self.qa / "qa.md").write_bytes(b"fixture")
        self.audit = {
            "format": "playable-parameter-audit",
            "version": 1,
            "ok": True,
            "sha256": digest,
            "errors": [],
            "fields": [
                {
                    "group": "建造",
                    "label": "价格",
                    "path": "tower.price",
                    "type": "integer",
                    "default": 5,
                    "value": 5,
                }
            ],
            "groups": {"建造": 1},
            "writableCount": 1,
        }
        self.save_audit()
        self.finish = [
            "finish",
            "--title",
            "修改价格",
            "--source",
            "game.js",
            "--revision",
            "test-base",
            "--evidence",
            self.qa / "qa.md",
            "--audit",
            self.qa / "params.json",
            "--require-path",
            "tower.price",
            "--build",
            "test build",
            "--register",
            "--parent",
            self.base["id"],
        ]

    def save_audit(self):
        (self.root / self.qa / "params.json").write_text(json.dumps(self.audit), encoding="utf-8")

    def test_checked_registration_preserves_source_and_original_and_reuses_same_bytes(self):
        state = self.call("delivery", "check", "--candidate", self.qa / "game.html")
        self.assertFalse(state["aligned"])
        self.assertEqual(state["matchingVersions"], [])
        self.assertEqual(state["qa"], self.qa.as_posix())
        self.call("delivery", *self.finish, fail="来自不同 HTML")
        self.file.write_bytes(self.candidate)
        self.call("delivery", *self.finish[:-3], fail="当前工作包和入口不同")
        self.call("delivery", *self.finish[:-1], "stale", fail="父版已变化")
        result = self.call("delivery", *self.finish)
        self.assertEqual(result["current"]["parentId"], self.base["id"])
        self.assertTrue(self.call("delivery", "check")["aligned"])
        self.assertEqual(result, self.call("delivery", *self.finish))
        self.call("delivery", *self.finish[:-1], "wrong", fail="父版不符")
        receipt = self.root / result.pop("receipt")
        self.assertEqual(result, json.loads(receipt.read_bytes()))
        self.assertEqual(
            result["sourceSnapshot"]["sha256"],
            sha((self.root / result["sourceSnapshot"]["path"]).read_bytes()),
        )
        (self.root / "game.js").write_bytes(b"const price = 7;")
        with ZipFile(self.root / result["sourceSnapshot"]["path"]) as z:
            self.assertEqual(z.namelist(), ["game.js"])
            self.assertEqual(z.read("game.js"), b"const price = 5;")
        self.assertEqual((self.root / ".workbench/objects" / sha(self.old)).read_bytes(), self.old)
        self.assertEqual(self.call("project_versions", "--project", ".", "verify")["versions"], 2)

    def test_empty_incomplete_or_wrong_audit_cannot_register(self):
        self.file.write_bytes(self.candidate)
        self.call("delivery", *self.finish, "--require-path", "income.rate", fail="缺少预期参数")
        self.audit.update(fields=[], groups={}, writableCount=0)
        self.save_audit()
        self.call("delivery", *self.finish, fail="可写参数为空")
        self.assertEqual(self.call("delivery", "check")["current"]["seq"], 1)
        self.assertFalse((self.root / self.qa / "delivery.json").exists())

    def test_reject_shortcuts_and_qa_entry(self):
        self.call("delivery", "check", "--entry", self.qa / "game.html", fail="验收")
        self.file.write_bytes(b'<meta name="playable-stage-link" content="1"><html></html>')
        self.call("delivery", "check", fail="快捷页")

    def test_check_stage_zip_and_sibling_shortcuts(self):
        self.candidate = (
            b'<html><head><script type="application/json" id="playable-stages">'
            b'{"version":1,"stages":[{"id":"one","name":"One"},{"id":"two","name":"Two"}]}'
            b"</script></head><body>demo</body></html>"
        )
        self.prepare()
        self.file.write_bytes(self.candidate)
        dest = self.qa / "stages.zip"
        self.call("delivery", *self.finish, fail="--stage-zip")
        (self.file.parent / "stage-previews").mkdir()
        for data in [self.old, self.candidate]:
            with ZipFile(self.root / dest, "w") as z:
                z.writestr(self.file.name, data)
                for stage in ["one", "two"]:
                    name = f"stage-previews/{stage}.stage.html"
                    link = (
                        f'<meta name="playable-stage-link"><a href="../演示.html#playable-stage={stage}">'
                    ).encode()
                    z.writestr(name, link)
                    (self.file.parent / name).write_bytes(link)
            if data == self.old:
                self.call("delivery", *self.finish, "--stage-zip", dest, fail="主文件与入口不一致")
        result = self.call("delivery", *self.finish, "--stage-zip", dest)
        self.assertEqual(result["entry"]["stages"], ["one", "two"])
        (self.file.parent / "stage-previews/one.stage.html").write_bytes(b"stale")
        self.call("delivery", *self.finish, "--stage-zip", dest, fail="快捷入口不一致")


if __name__ == "__main__":
    unittest.main()

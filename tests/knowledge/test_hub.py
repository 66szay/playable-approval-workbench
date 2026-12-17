"""Self-contained regression of the local library interchange and project tools."""

import base64
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

HERE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(HERE / "scripts"))
from kbtools.pack import read_json, validate, save_json
from kbtools.projects import analyze, create_project, load_manifest, match, split
from kbtools.operations import install, archive_library, catalog, change_report
from kbtools.project_runner import inspect, status, record, unpack, publish_directory
from kbtools.snapshot import snapshot, verify as check_snapshot
from kbtools.portal import refresh
from deploy_knowledge import install as deploy


class HubTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.tmp = Path(folder.name)
        self.folder = self.tmp / "projects/demo"
        self.folder.mkdir(parents=True)
        self.root = self.tmp / "pipeline"
        self.root.mkdir()
        self.lib = self.tmp / "demo.playkb.zip"
        self.setup_project()

    def setup_project(self):
        project = self.folder
        (project / "hud").mkdir()
        (project / "hud/coin.png").write_bytes(b"example bytes")
        (project / "hud/portrait.png").write_bytes(b"example bytes")
        save_json(project / "hud/coin.png.meta", {"uuid": "coin"})
        save_json(project / "hud/portrait.png.meta", {"uuid": "portrait"})
        save_json(project / "ref.prefab", [{"__type__": "cc.Node", "sprite": {"__uuid__": "coin@123"}}])
        save_json(project / "package.json", {"creator": {"version": "3.8.6"}})
        (project / "README.md").write_text(
            "# 组件验收\n" + ("内容 " * 500) + "拖合验收细节", encoding="utf8"
        )
        (project / "game.js").write_text("throw Error('Source is never executed')", encoding="utf8")
        (project / ".env").write_text("test")
        (project / "node_modules").mkdir()
        (project / "node_modules/bad.js").write_text("must not include")
        (project / "assets").mkdir()
        (project / "credentials.json").write_text("{}")
        self.report = analyze(project, "示例", "fixture").write(self.lib)

    def test_analysis(self):
        doc = load_manifest(self.lib)
        self.assertEqual("cocos", doc["engine"])
        self.assertEqual(self.report["blobs"], self.report["files"] - 1)
        self.assertEqual(len(list(match(doc, text="拖合验收细节"))), 1)
        self.assertEqual(len(list(match(doc, kind="hud"))), 1)
        self.assertTrue(
            all("node_modules" not in f["path"] and "credentials" not in f["path"] for f in doc["files"])
        )
        self.assertEqual(doc["analysis"]["unresolvedCount"], 0)
        f = next(f for f in doc["files"] if f["path"] == "ref.prefab")
        self.assertEqual(len(f["links"]), 1)
        part = self.tmp / "part.playkb.zip"
        got = split(self.lib, part, "test", "引用", "cocos", ids=["a-" + f["id"]])
        self.assertEqual(got["files"], 3)
        self.assertEqual(
            {v["path"] for v in load_manifest(part)["files"]},
            {"ref.prefab", "hud/coin.png", "hud/coin.png.meta"},
        )
        with self.assertRaises(ValueError):
            split(self.lib, self.tmp / "bad.playkb.zip", "id", "none", ids=["bad"])

    def test_implicit_data_and_historical_files(self):
        p = self.tmp / "demo-inline"
        p.mkdir()
        (p / "evidence").mkdir()
        (p / "evidence/old.html").write_text("cc.director")
        skeleton = json.dumps({"skeleton": {"spine": "4.2.44"}, "bones": [], "animations": {"idle": {}}})
        urls = [
            ("atlas", "text/plain", "rig.png\nsize: 720, 1280"),
            ("json", "application/json", skeleton),
            ("png", "image/png", "data"),
        ]
        names, files = {}, {}
        for name, mime, raw in urls:
            digest = hashlib.sha256(raw.encode()).hexdigest()
            names["demo-rig-" + name] = digest
            files[digest] = "data:" + mime + ";base64," + base64.b64encode(raw.encode()).decode()
        (p / "index.html").write_text(
            "<script>const s=" + json.dumps(files) + ";const names=" + json.dumps(names) + "</script>"
        )
        doc = analyze(p, include_evidence=True).manifest()
        self.assertEqual(doc["engine"], "html")
        self.assertEqual(doc["analysis"]["embedded"], 3)
        self.assertEqual(
            next(e for e in doc["entries"] if e["kind"] == "spine")["preview"]["type"], "spine"
        )
        self.assertFalse(any(v["path"].startswith("evidence") for v in analyze(p).files.values()))
        (p / "index.html").write_text('<div id="Cocos3dGameContainer"></div>')
        self.assertEqual(analyze(p).doc["engine"], "cocos")

    def test_portable_workspace(self):
        root = self.tmp / "work"
        first = create_project(self.lib, root, brief="示例验收", unpack=False)
        self.assertEqual(first["next"], "reference-analysis")
        self.assertEqual(inspect(root)["verifiedBlobs"], self.report["blobs"])
        self.assertEqual(len(inspect(root, query="拖合验收细节")), 1)
        self.assertEqual(unpack(root)["files"], self.report["files"])
        with self.assertRaises(ValueError):
            unpack(root)
        evidence = root / "design/需求.md"
        record(root, first["next"], evidence, "fixture")
        self.assertEqual(status(root)["next"], "pm-confirmation")
        evidence.write_text("modified", encoding="utf8")
        self.assertEqual(status(root)["next"], first["next"])
        record(root, first["next"], evidence, "fixture v2")
        self.assertEqual(len(list((root / "records").iterdir())), 2)
        with self.assertRaises(ValueError):
            record(root, first["next"], self.lib, "outside")
        with self.assertRaises(ValueError):
            create_project(self.lib, root)
        (root / "knowledge.playkb.zip").write_bytes(b"damaged")
        with self.assertRaises(ValueError):
            status(root)

    def test_add_compare_archive_and_restore(self):
        self.assertEqual(install(self.root, self.lib)["result"], "installed")
        self.assertEqual(install(self.root, self.lib)["result"], "unchanged")
        self.assertEqual(len(catalog(self.root, True)), 1)
        (self.folder / "README.md").write_text("# Change", encoding="utf8")
        other = self.tmp / "modified.playkb.zip"
        analyze(self.folder, "修改版", "fixture").write(other)
        self.assertEqual(change_report(self.lib, other)["counts"]["changed"], 1)
        with self.assertRaises(ValueError):
            install(self.root, other)
        archive = archive_library(self.root, "fixture")
        self.assertEqual(catalog(self.root), [])
        self.assertEqual(install(self.root, Path(archive["archived"]))["result"], "installed")
        with self.assertRaises(ValueError):
            analyze(self.folder, "other", "different").write(self.lib, True)
        analyze(self.folder, "修改版", "fixture").write(self.lib, True)
        self.assertEqual(len(list(self.tmp.glob("demo.playkb.zip.previous-*"))), 1)

    def test_reject_tampering_and_incomplete_layout(self):
        broken = self.tmp / "wrong.playkb.zip"
        with ZipFile(self.lib) as src, ZipFile(broken, "w") as dst:
            for n in src.namelist():
                dst.writestr(n, src.read(n) if n == "knowledge.json" else b"x" * src.getinfo(n).file_size)
        with self.assertRaises(ValueError):
            install(self.root, broken)
        self.assertFalse(catalog(self.root))
        doc = load_manifest(self.lib)
        doc["entries"][0]["preview"] = {
            "type": "layout",
            "area": [0, 0, 1, 1],
            "layers": [{"x": 0, "y": 0, "w": 1, "h": 1, "skeleton": "absent"}],
        }
        with self.assertRaises(ValueError):
            validate(doc)
        doc = load_manifest(self.lib)
        doc["files"][0]["links"] = ["not-here"]
        with self.assertRaises(ValueError):
            validate(doc)
        doc["files"][0]["path"] = "../escape"
        with self.assertRaises(ValueError):
            validate(doc)

    def test_installation_and_local_navigation(self):
        self.assertTrue(deploy(self.root)["installed"])
        self.assertEqual(deploy(self.root, True)["pending"], [])
        install(self.root, self.lib)
        report = refresh(self.root)
        self.assertEqual(report["libraries"], 1)
        self.assertEqual(refresh(self.root)["libraries"], 1)
        path = self.root / "knowledge-center/README.md"
        path.write_text("user edit", encoding="utf8")
        with self.assertRaises(ValueError):
            deploy(self.root)
        self.assertEqual(path.read_text(encoding="utf8"), "user edit")
        self.assertEqual(read_json(self.root / "knowledge-center/reports/inventory.json")["version"], 1)

    def test_transient_directory_locks_and_concurrent_destination(self):
        stage = self.tmp / "staging"
        dest = self.tmp / "published"
        stage.mkdir()
        locked = PermissionError("busy")
        locked.winerror = 32
        with (
            patch.object(Path, "rename", side_effect=[locked, locked, None]) as rename,
            patch("time.sleep") as backoff,
        ):
            publish_directory(stage, dest)
            self.assertEqual(3, rename.call_count)
            self.assertEqual(2, backoff.call_count)
        with (
            patch.object(Path, "rename", side_effect=locked),
            patch("time.sleep", side_effect=lambda _: dest.mkdir()),
        ):
            with self.assertRaises(ValueError):
                publish_directory(stage, dest)
        self.assertTrue(stage.exists() and dest.exists())

    def test_usable_only_split_excludes_indirectly_blocked_dependencies(self):
        b = analyze(self.folder, "示例", "fixture")
        pic = next(f for f in b.files.values() if f["path"] == "hud/coin.png")
        pic["state"] = "blocked"
        doc = self.tmp / "restricted.playkb.zip"
        b.write(doc)
        dest = self.tmp / "approved-scope.playkb.zip"
        with self.assertRaises(ValueError):
            split(doc, dest, "subset", "筛选")
        report = split(doc, dest, "subset", "筛选", usable_only=True)
        exported = load_manifest(dest)
        self.assertGreaterEqual(len(report["warnings"]), 3)
        self.assertFalse(any(f["path"] in {"hud/coin.png", "ref.prefab"} for f in exported["files"]))
        self.assertFalse(any(e["kind"] == "hud" for e in exported["entries"]))
        self.assertTrue(any(f["path"] == "hud/portrait.png" for f in exported["files"]))

    def test_snapshot_preserves_origins(self):
        save_json(self.root / "knowledge-base/index/files.json", {"files": []})
        save_json(self.root / "modules/index.json", {"modules": []})
        raw = self.root / "README.md"
        raw.write_bytes(b"unchanged")
        dst = self.tmp / "archive.zip"
        stats = snapshot(self.root, dst)
        self.assertEqual(stats["verifiedFiles"], 3)
        self.assertEqual(check_snapshot(dst, self.root)["verifiedFiles"], 3)
        with self.assertRaises(ValueError):
            snapshot(self.root, dst)
        raw.write_bytes(b"new")
        with self.assertRaises(ValueError):
            check_snapshot(dst, self.root)
        self.assertEqual(check_snapshot(dst)["verifiedFiles"], 3)


if __name__ == "__main__":
    unittest.main()

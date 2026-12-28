"""Native directory storage, CLI exchange, safe recovery and project isolation."""

import argparse
from contextlib import ExitStack
import json
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
from playwright.sync_api import sync_playwright, expect
from verify_projects import act, files, GAME, WORKBENCH, LITE, backup, route_picker
from review_test_support import ROOT, native_file_context


def cli(root, *args):
    command = [
        sys.executable,
        "-B",
        "-X",
        "utf8",
        str(ROOT / "scripts/project_versions.py"),
        "--project",
        str(root),
        *map(str, args),
    ]
    return json.loads(subprocess.check_output(command))


def verify_legacy_starter(ctx, page, root):
    starter = WORKBENCH.with_name("blank-project.html").read_bytes()
    edited = starter.replace(b"</main>", b'<span id="first-change">Hello</span></main>')
    for name, entry in [("旧空白工程", starter), ("已有入口改动", edited)]:
        folder = root / name
        before = cli(folder, "init", "--name", name, "--engine", "cocos")
        assert not before["versions"]
        index = folder / "index.html"
        index.write_bytes(entry)
        act(page, "open")
        route_picker(ctx, page, folder)
        act(page, "disk")
        expect(page.locator("#pj-base")).to_contain_text("#0001")
        doc = cli(folder, "status")
        version, = doc["versions"]
        assert doc["id"] == before["id"] and doc["engine"] == "cocos"
        assert version["kind"] == ("starter" if entry == starter else "detected")
        assert version["packages"][0]["sha256"] == hashlib.sha256(entry).hexdigest()
        assert index.read_bytes() == entry
        if entry == starter:
            # Simulate editing the entry while the first import dialog is open.
            page.locator("#pj-switch").click()
            act(page, "add")
            files(page, "#pj-files", {"name": "real.html", "mimeType": "text/html", "buffer": GAME})
            act(page, "scan-next")
            index.write_bytes(edited)
            act(page, "confirm-scan")
            expect(page.locator("#pj-base")).to_contain_text("#0002")
            assert index.read_bytes() == edited
        else:
            expect(page.frame_locator("#game-frame").locator("#first-change")).to_have_text("Hello")
        page.locator("#pj-switch").click()
        act(page, "settings")
        act(page, "leave")


def verify_folder_button(page, root, out):
    # A local HTML file has no paired service. Even a short-lived request
    # inside the project would be an unexpected write here.
    button = page.locator("#pj-open-folder")
    expect(button).to_be_visible()
    manifest = root / ".workbench/project.json"
    before = manifest.read_bytes()
    page.evaluate("""() => {
        window.originalPickers = [window.showOpenFilePicker, window.showDirectoryPicker];
        window.pickerCalls = 0;
        window.showOpenFilePicker = window.showDirectoryPicker = () => { window.pickerCalls++; };
        window.requestsCreated = [];
        const proto = FileSystemDirectoryHandle.prototype;
        window.originalGetFileHandle = proto.getFileHandle;
        proto.getFileHandle = function(name, options) {
            if (options?.create && name.endsWith('.request')) window.requestsCreated.push(name);
            return originalGetFileHandle.call(this, name, options);
        };
    }""")
    button.hover()
    expect(page.locator("#control-hint")).to_contain_text("打开工程文件夹")
    if out:
        page.screenshot(path=out / ("folder-" + root.name + ".png"))
    button.click()
    expect(page.locator("#pj-message")).to_contain_text("协同")
    expect(page.locator("#toast")).to_contain_text("协同")
    expect(page.locator("#pj-dialog")).not_to_have_attribute("aria-busy", "true")
    assert page.evaluate("requestsCreated") == []
    assert page.evaluate("pickerCalls") == 0
    page.evaluate("""() => {
        [window.showOpenFilePicker, window.showDirectoryPicker] = originalPickers;
        FileSystemDirectoryHandle.prototype.getFileHandle = originalGetFileHandle;
    }""")
    assert manifest.read_bytes() == before
    expect(page.locator("#pj-dialog")).to_be_hidden()


def verify_directory_import(ctx, page, src, out):
    loc = page.locator
    source = src / "hope-rv-trip-cocos"
    (source / "build").mkdir(parents=True)
    original = {
        "package.json": b'{"creator":{"version":"3.8.8"}}',
        "index.html": b'<script src="app.js"></script>',
        "build.json": b'{"entry":"build/v1.html"}',
        "build/v1.html": GAME,
        "build/v2.html": GAME + b"<!--v2-->",
    }
    for name, data in original.items():
        (source / name).write_bytes(data)
    manifest = source / ".workbench/project.json"
    act(page, "import")
    route_picker(ctx, page, source)
    page.evaluate("""() => {
        window.pickCount = 0;
        window.showDirectoryPicker = async () => { window.pickCount++; return window.folder; };
    }""")
    act(page, "folder")
    act(page, "scan-next")
    expect(loc("#pj-folder-name")).to_have_text(source.name)
    expect(loc("#pj-engine")).to_have_value("cocos")
    expect(loc("[data-pj=unpick]")).to_be_hidden()
    if out:
        loc("#pj-dialog").screenshot(path=out / "import-directory.png")
    loc("#pj-name").fill("房车旅行")
    act(page, "scan-prev")
    act(page, "scan-next")
    expect(loc("#pj-folder-name")).to_have_text(source.name)
    assert not (source / ".workbench").exists()
    act(page, "confirm-scan")
    expect(loc("#pj-current")).to_have_text("房车旅行")
    verify_folder_button(page, source, out)
    assert page.evaluate("window.pickCount") == 1
    assert not (source / source.name).exists() and not (source / "房车旅行").exists()
    assert len(json.loads(manifest.read_bytes())["versions"]) == 2
    assert all((source / name).read_bytes() == data for name, data in original.items())
    loc("#pj-switch").click()
    act(page, "settings")
    expect(loc("#pj-page")).to_contain_text("仅开发目录")
    act(page, "leave")
    expect(loc("#pj-open-folder")).to_be_hidden()

    # Selecting the same root again must neither nest a project nor replace its history.
    previous = manifest.read_bytes()
    act(page, "import")
    act(page, "folder")
    act(page, "scan-next")
    act(page, "pick")
    expect(loc("#pj-folder-name")).to_have_text(source.name)
    act(page, "confirm-scan")
    expect(loc("#pj-message")).to_contain_text("打开工程")
    assert not (source / source.name).exists() and manifest.read_bytes() == previous
    other = src / "另存目录"
    other.mkdir()
    route_picker(ctx, page, other)
    act(page, "pick")
    expect(loc("#pj-folder-name")).to_have_text(other.name)
    act(page, "unpick")
    expect(loc("#pj-folder-name")).to_have_text(source.name)
    act(page, "pick")
    act(page, "confirm-scan")
    expect(loc("#pj-dialog")).to_be_hidden()
    verify_folder_button(page, other, out)
    assert (other / ".workbench/project.json").is_file() and not (other / source.name).exists()
    assert manifest.read_bytes() == previous


def test(pw, out):
    with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as tmp, ExitStack() as stack:
        root = Path(tmp)
        src = root / "旧项目"
        dist = src / "dist"
        work = root / "版本工程"
        work.mkdir()
        (work / "保留.txt").write_text("原样", encoding="utf8")
        (src / "assets").mkdir(parents=True)
        (src / "package.json").write_text('{"creator":{"version":"3.8.8"}}')
        for k in ["v33", "v34", "v35"]:
            (dist / k).mkdir(parents=True)
            (dist / k / "index.html").write_bytes(GAME + k.encode())
        (dist / "v33" / "二号.html").write_bytes(GAME)
        (dist / "别名.html").write_bytes(GAME)
        (dist / "资料对照.html").write_bytes(b"<p>do not import</p>")
        (src / "dist" / "other.htm").write_bytes(b'<script src="dependency.js"></script>')
        expected = {p.relative_to(src): p.read_bytes() for p in src.rglob("*") if p.is_file()}
        ctx = native_file_context(pw, root / "user", viewport={"width": 1440, "height": 960})
        stack.callback(ctx.close)
        page = ctx.pages[0]
        page.set_default_timeout(30000)
        errors = []
        ctx.on("weberror", lambda e: errors.append(str(e.error)))
        loc = page.locator
        page.goto(WORKBENCH.as_uri())
        try:
            act(page, "import")
            route_picker(ctx, page, work)
            files(page, "#pj-folder", src)
            expect(loc("#pj-engine")).to_have_value("cocos")
            expect(loc(".pj-scan-row")).to_have_count(4)
            expect(loc("#pj-page")).to_contain_text("1 个重复位置")
            act(page, "scan-next")
            expect(loc("#pj-mode")).to_have_value("group")
            act(page, "pick")
            if out:
                page.screenshot(path=out / "import.png")
            act(page, "confirm-scan")
            page.locator("#pj-switch").click()
            expect(loc(".pj-version")).to_have_count(3)
            parent = work
            work = next(p for p in parent.iterdir() if p.is_dir())
            manifest = work / ".workbench" / "project.json"
            doc = json.loads(manifest.read_bytes())
            active = next(f for v in doc['versions'] for f in v['packages'] if f['id']==doc['current'])
            assert hashlib.sha256((work/'index.html').read_bytes()).hexdigest() == active['sha256']
            assert json.loads((work/'build.json').read_bytes()) == {'entry':'index.html','checks':[]}
            assert (work/'inbox').is_dir()
            assert all(v["origin"] == "unknown" for v in doc["versions"])
            assert sorted(len(v["packages"]) for v in doc["versions"]) == [1, 1, 2]
            assert (parent / "保留.txt").read_text(encoding="utf8") == "原样"
            assert cli(work, "verify")["files"] == 4
            assert expected == {p.relative_to(src): p.read_bytes() for p in src.rglob("*") if p.is_file()}
            # Write real deliverables into the disposable project. A pre-existing
            # file with different bytes must survive retries untouched.
            act(page, "deliveries")
            loc("[data-cart]").first.check()
            loc("[data-cart]").nth(1).check()
            act(page, "new-delivery")
            loc("#pj-version-title").fill("同名交付")
            act(page, "freeze")
            act(page, "folder-delivery")
            expect(loc("#pj-message")).to_contain_text("已写入并核验")
            shipment = work / "交付包/D001-同名交付"
            receipt = json.loads((shipment / "交付清单.json").read_bytes())
            assert len(receipt["items"]) == 2 and len(list(shipment.glob("*.html"))) == 2
            for row in receipt["items"]:
                assert hashlib.sha256((shipment / row["name"]).read_bytes()).hexdigest() == row["sha256"]
            sample = shipment / receipt["items"][0]["name"]
            sample.write_bytes(b"external change")
            act(page, "folder-delivery")
            expect(loc("#pj-message")).to_contain_text("保留原文件")
            assert sample.read_bytes() == b"external change"
            # A second writer must not replace the document read by the first.
            other = ctx.new_page()
            other.goto(LITE.as_uri())
            act(other, "resume")
            verify_folder_button(other, work, out)
            other.locator("#pj-switch").click()
            expect(other.locator(".pj-version")).to_have_count(3)
            act(page, "activity")
            act(page, "log")
            loc("#pj-note").fill("第一窗口的修改")
            act(page, "record-log")
            act(other, "activity")
            act(other, "log")
            other.locator("#pj-note").fill("第二窗口的修改")
            act(other, "record-log")
            expect(other.locator("#pj-message")).to_contain_text("更改")
            other.close()
            assert "第一窗口的修改" in manifest.read_text(encoding="utf8")
            assert "第二窗口的修改" not in manifest.read_text(encoding="utf8")
            act(page, "settings")
            act(page, "leave")
            page.reload()
            act(page, "open")
            (work / "index.html").write_bytes(b"<!-- manually edited -->")
            (work / "build.json").unlink()
            (work / "inbox").rmdir()
            route_picker(ctx, page, work)
            act(page, "disk")
            page.locator("#pj-switch").click()
            assert (work / "index.html").read_bytes() == b"<!-- manually edited -->"
            assert (work / "inbox").is_dir() and (work / "build.json").is_file()
            expect(loc(".pj-version")).to_have_count(3)
            act(page, "settings")
            # Simulate a missing file only in this disposable fixture.
            record = doc["versions"][0]["packages"][0]
            original = work / ".workbench" / "objects" / record["sha256"]
            raw = original.read_bytes()
            original.unlink()
            act(page, "check")
            expect(loc("#pj-page")).to_contain_text("缺件")
            act(page, "repair")
            files(
                page, "#pj-repair", {"name": "错误.html", "mimeType": "text/html", "buffer": b"<p>wrong</p>"}
            )
            expect(loc("#pj-message")).to_contain_text("不匹配")
            assert not original.exists()
            files(page, "#pj-repair", {"name": "找回.html", "mimeType": "text/html", "buffer": raw})
            expect(loc("#pj-page")).to_contain_text("原件校验通过")
            assert original.read_bytes() == raw
            act(page, "back")
            act(page, "leave")
            # A pre-build guard and two overwrites of a conventional dist path.
            file = work / "index.html"
            file.write_bytes(GAME)
            assert cli(work, "protect", file)["added"] == 0
            file.write_bytes(GAME + b"<!--NEW-->")
            built = cli(work, "register", file, "--title", "外部构建", "--parent", "current")
            assert built["seq"] == 4
            assert cli(work, "protect", file)["added"] == 0
            file.write_bytes(GAME + b"<!--NEXT-->")
            newest = cli(work, "register", file, "--title", "下一版", "--parent", built["id"])
            assert newest["parentId"] == built["id"]
            assert (
                work / ".workbench" / "objects" / built["packages"][0]["sha256"]
            ).read_bytes() == GAME + b"<!--NEW-->"
            assert cli(work, "verify")["files"] == 6
            archived = root / "project.playproj.zip"
            cli(work, "backup", archived)
            act(page, "open")
            files(page, "#pj-archive", archived)
            route_picker(ctx, page, parent)
            act(page, "unpack")
            page.locator("#pj-switch").click()
            expect(loc(".pj-version")).to_have_count(5)
            copied, _ = backup(page)
            assert copied["id"] != doc["id"]
            assert copied["copiedFrom"] == doc["id"]
            assert copied["versions"][-1]["parentId"] == built["id"]
            act(page, "leave")
            verify_legacy_starter(ctx, page, root)
            verify_directory_import(ctx, page, root, out)
            assert not errors, errors
            return dict(
                nativeHandles=True,
                legacyStarter=True,
                directoryImport=True,
                offlineFolderReadOnly=True,
                oldFilesReadOnly=True,
                missingFileRelinked=True,
                folderDelivery=True,
                conflictDetected=True,
                cliExchange=True,
                versions=len(copied["versions"]),
                errors=errors,
            )
        except Exception:
            print("Error", loc("#pj-message").text_content(), errors)
            if out:
                page.screenshot(path=out / "storage-failure.png")
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        print(json.dumps(test(pw, args.out), ensure_ascii=False, indent=2))

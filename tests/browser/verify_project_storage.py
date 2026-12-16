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
from verify_projects import act, files, GAME, WORKBENCH, LITE, backup
from review_test_support import ROOT


def route_picker(context, page, directory):
    # Native test-directory handle, disposable browser profile. No OS dialogs.
    page.evaluate("""() => {
        if(!window.folderBridge) {
          window.folderBridge = true;
          const receive = async e=>{
            e.preventDefault();e.stopImmediatePropagation();
            if(e.type==='drop') window.folder=await e.dataTransfer.items[0].getAsFileSystemHandle();
          };
          for(const type of ['dragenter','dragover','drop'])window.addEventListener(type,receive,true);
        }
        window.folder=null;
        window.showDirectoryPicker=async()=>window.folder;
    }""")
    cdp = context.new_cdp_session(page)
    for kind in ["dragEnter", "dragOver", "drop"]:
        cdp.send(
            "Input.dispatchDragEvent",
            dict(type=kind, x=12, y=12, data=dict(items=[], files=[str(directory)], dragOperationsMask=1)),
        )
    page.wait_for_function("name=>window.folder?.kind==='directory'&&folder.name===name", arg=directory.name)
    cdp.detach()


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
        profile = root / "user"
        pref = profile / "Default" / "Preferences"
        pref.parent.mkdir(parents=True)
        pref.write_text(
            json.dumps({"profile": {"default_content_setting_values": {"file_system_write_guard": 1}}})
        )
        ctx = pw.chromium.launch_persistent_context(
            str(profile),
            channel="chrome",
            offline=True,
            accept_downloads=True,
            viewport={"width": 1440, "height": 960},
        )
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
            expect(loc(".pj-version")).to_have_count(3)
            manifest = work / ".workbench" / "project.json"
            doc = json.loads(manifest.read_bytes())
            assert all(v["origin"] == "unknown" for v in doc["versions"])
            assert sorted(len(v["packages"]) for v in doc["versions"]) == [1, 1, 2]
            assert (work / "保留.txt").read_text(encoding="utf8") == "原样"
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
            route_picker(ctx, page, work)
            act(page, "disk")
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
            act(page, "unpack")
            expect(loc(".pj-version")).to_have_count(5)
            copied, _ = backup(page)
            assert copied["id"] != doc["id"]
            assert copied["copiedFrom"] == doc["id"]
            assert copied["versions"][-1]["parentId"] == built["id"]
            assert not errors, errors
            return dict(
                nativeHandles=True,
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

"""Exercise both independent output paths using disposable native directory handles."""

from contextlib import ExitStack
import hashlib
import zipfile
import json
import tempfile
import time
from pathlib import Path

from playwright.sync_api import sync_playwright, expect
from review_test_support import APPROVAL_DEMO, WORKBENCH


def route(ctx, page, folder, key):
    # Pick only under our new disposable directory, without touching a user's
    # browser profile or automating the system file-selection dialog.
    page.evaluate("""()=>{
        if (window.testPicker) return;
        window.testPicker=true;
        const receive=async e=>{
          e.preventDefault(); e.stopImmediatePropagation();
          if(e.type==='drop') window.picked=await e.dataTransfer.items[0].getAsFileSystemHandle();
        };
        for(const type of ['dragenter','dragover','drop']) window.addEventListener(type,receive,true);
        window.showDirectoryPicker=async()=>picked;
    }""")
    cdp = ctx.new_cdp_session(page)
    for event in ["dragEnter", "dragOver", "drop"]:
        cdp.send(
            "Input.dispatchDragEvent",
            {
                "type": event,
                "x": 15,
                "y": 15,
                "data": {"items": [], "files": [str(folder)], "dragOperationsMask": 1},
            },
        )
    page.wait_for_function("name=>window.picked?.kind==='directory' && picked.name===name", arg=folder.name)
    page.locator("#pick-folder-" + key).click()
    expect(page.locator("#folder-" + key)).to_have_text(folder.name)
    expect(page.locator("#location-state")).to_contain_text("已记住")


def written(page, folder, pattern, count=1):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        # Windows can expose a non-empty size before the browser releases its exclusive writer.
        files = []
        for file in sorted(folder.glob(pattern)):
            try:
                with file.open('rb') as stream:
                    if stream.read(1):
                        files.append(file)
            except (FileNotFoundError, PermissionError):
                continue
        if len(files) >= count:
            return files
        page.wait_for_timeout(80)
    raise AssertionError(
        (
            list(folder.iterdir()),
            page.locator("#export-reason").text_content(),
            page.locator("#toast").text_content(),
        )
    )


def test(pw, workbench):
    with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp, ExitStack() as stack:
        root = Path(tmp)
        json_dir, game_dir = root / "审批记录", root / "最终包体"
        json_dir.mkdir()
        game_dir.mkdir()
        profile = root / "temp-profile"
        pref = profile / "Default" / "Preferences"
        pref.parent.mkdir(parents=True)
        pref.write_text(
            json.dumps({"profile": {"default_content_setting_values": {"file_system_write_guard": 1}}}),
            encoding="utf8",
        )
        ctx = pw.chromium.launch_persistent_context(
            str(profile), offline=True, channel="chrome", accept_downloads=True
        )
        stack.callback(ctx.close)
        page = ctx.pages[0]
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(workbench.as_uri())
        loc = page.locator
        loc("#file-input").set_input_files(APPROVAL_DEMO)
        expect(loc("#pause-button")).to_be_enabled()
        if "lite" in workbench.name:
            loc("#brush-button").click()
            loc("#note-text").fill("导出目录实测")
            loc("#close-note").click()
        with page.expect_download() as initial:
            loc("#export-game").click()
        expected = initial.value.path().read_bytes()
        name = initial.value.suggested_filename
        prev = game_dir / name
        prev.write_bytes(b"pre-existing")
        loc("#location-open").click()
        route(ctx, page, json_dir, "json")
        route(ctx, page, game_dir, "package")
        loc("#location-close").click()
        loc("#export-game").click()
        variants = written(page, game_dir, "*.html", 2)
        assert prev.read_bytes() == b"pre-existing"
        assert next(p for p in variants if p != prev).read_bytes() == expected
        loc("#export-button").click()
        records = written(page, json_dir, "*.json")
        assert json.loads(records[0].read_bytes())["schemaVersion"] == 1
        loc("[data-work=params]").click()
        expect(loc("#params-export")).to_be_enabled()
        loc("#params-export").click()
        assert any(
            json.loads(v.read_bytes()).get("format") == "html-shell-profile"
            for v in written(page, json_dir, "*.json", 2)
        )
        assert not list(json_dir.glob("*.html")) and not list(game_dir.glob("*.json"))
        loc("[data-work=packages]").click()
        loc("#pkg-export").click()
        written(page, game_dir, "*.html", 3)
        loc("#pkg-check").click()
        loc("#pkg-scene-note").fill("自动回归夹具，验证退回记录的导出位置。")
        loc("#pkg-param-note").fill("默认积分。")
        loc("#pkg-reviewer").fill("临时测试夹具")
        loc("#pkg-approval [value=changes]").click()
        changes = json.loads(written(page, json_dir, "workbench.changes.json")[0].read_bytes())
        assert changes["decision"] == "changes-requested"
        assert changes["html_sha256"] == hashlib.sha256(APPROVAL_DEMO.read_bytes()).hexdigest()
        loc("#pkg-files").set_input_files(
            {"name": "第二份.html", "mimeType": "text/html", "buffer": APPROVAL_DEMO.read_bytes() + b"\n"}
        )
        expect(loc("#pkg-count")).to_have_text("2 个")
        expect(loc("#pkg-export")).to_be_enabled()
        expect(loc("#pkg-approval")).not_to_be_visible()
        loc("#pkg-name").fill("导出路径回归")
        expect(loc("#pkg-name")).to_have_value("导出路径回归")
        loc("#pkg-export").click()
        with zipfile.ZipFile(written(page, game_dir, "导出路径回归.zip")[0]) as z:
            assert len(z.namelist()) == 2 and not z.testzip()
        assert not list(json_dir.glob("*.zip")) and not list(game_dir.glob("*.json"))
        page.reload()
        loc("#location-open").click()
        for t, dir in [("json", json_dir), ("package", game_dir)]:
            expect(loc("#folder-" + t)).to_have_text(dir.name)
        loc("#clear-folder-json").click()
        expect(loc("#folder-json")).to_contain_text("浏览器默认")
        expect(loc("#folder-package")).to_have_text(game_dir.name)
        loc("#location-close").click()
        loc("#file-input").set_input_files(APPROVAL_DEMO)
        expect(loc("#pause-button")).to_be_enabled()
        if "lite" in workbench.name:
            loc("#brush-button").click()
            loc("#note-text").fill("导出目录实测")
            loc("#close-note").click()
        with page.expect_download() as fallback:
            loc("#export-button").click()
        assert json.loads(fallback.value.path().read_bytes())["sessions"]
        # Simulate a later permission revocation. No native file should be
        # changed unless reauthorized. The fallback needs an explicit choice.
        page.evaluate("FileSystemDirectoryHandle.prototype.queryPermission=async()=>'denied'")
        loc("#export-game").click()
        expect(loc("#export-issue")).to_be_visible()
        with page.expect_download() as redirected:
            loc("#export-issue button[value=default]").click()
        assert redirected.value.path().read_bytes() == expected
        assert len(list(game_dir.glob("*.html"))) == 3
        loc("#location-open").click()
        loc("#clear-folder-package").click()
        expect(loc("#folder-package")).to_contain_text("浏览器默认")
        assert not errors, errors
        print(
            workbench.name,
            "native folders, collision handling, JSON, change request, HTML, batch ZIP, reload, fallback and reset passed",
        )


if __name__ == "__main__":
    with sync_playwright() as pw:
        for html in [WORKBENCH, WORKBENCH.with_name("playable-workbench-lite.html")]:
            test(pw, html)

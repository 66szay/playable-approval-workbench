"""Walk through blank, drag, recent, conflict recovery and archive validation."""

import argparse
import hashlib
import io
import json
from pathlib import Path
import tempfile
import zipfile
from playwright.sync_api import sync_playwright, expect
from verify_projects import ProjectBrowser, act, files, GAME, WORKBENCH, LITE, backup, visit, download, points, assert_score
from review_test_support import native_drop


def broken(data):
    buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as z, zipfile.ZipFile(buf, "w") as out:
        for name in z.namelist():
            out.writestr(name, b"broken" if name.startswith("objects/") else z.read(name))
    return buf.getvalue()


def verify(browser, path, out):
    errors = []
    ctx = browser.new_context(offline=True, accept_downloads=True, viewport={"width": 1366, "height": 864})
    pg = visit(ctx, path, errors)
    loc = pg.locator
    try:
        act(pg, "new")
        loc("#pj-name").fill("空白工程")
        act(pg, "create")
        preview = loc("#viewport-preview > #pj-blank-preview")
        expect(loc("#pj-dialog")).not_to_be_visible()
        expect(preview).to_be_visible()
        expect(pg.frame_locator("#pj-blank-preview").locator(".brand-mark")).to_be_visible()
        expect(loc("#stage-empty")).not_to_be_visible()
        expect(loc("#pj-save")).to_be_hidden()
        for mode, ratio in [("landscape", 16/9), ("portrait", 9/16)]:
            loc("#aspect-ratio").select_option(mode)
            box = preview.bounding_box()
            assert abs(box["width"]/box["height"] - ratio) < 0.02, box
        if out:
            pg.wait_for_timeout(2100)
            pg.screenshot(path=out / ("blank-" + path.stem + ".png"))
        loc("#pj-switch").click()
        expect(loc("#pj-page")).to_contain_text("还没有试玩版本")
        assert not loc("#game-frame").count()
        work = ctx.projects / "空白工程"
        assert (work / "inbox").is_dir() and (work / "build.json").is_file()
        assert (work / "index.html").read_bytes() == WORKBENCH.with_name("blank-project.html").read_bytes()
        act(pg, "log")
        loc("#pj-note").fill("从空白开始")
        act(pg, "record-log")
        act(pg, "versions")
        act(pg, "settings")
        act(pg, "leave")
        expect(preview).to_have_count(0)
        act(pg, "resume")
        expect(preview).to_be_visible()
        expect(loc("#pj-dialog")).not_to_be_visible()
        loc("#pj-switch").click()
        act(pg, "add")
        payload = [
            {"name": "index.html", "mimeType": "text/html", "buffer": GAME + b"<!--A-->"},
            {"name": "index.html", "mimeType": "text/html", "buffer": GAME + b"<!--B-->"},
        ]
        files(pg, "#pj-files", payload)
        expect(loc(".pj-scan-row")).to_have_count(2)
        act(pg, "scan-next")
        loc("#pj-version-title").fill("测试起点")
        act(pg, "scan-prev")
        expect(loc(".pj-scan-row")).to_have_count(2)
        act(pg, "scan-next")
        expect(loc("#pj-version-title")).to_have_value("测试起点")
        act(pg, "confirm-scan")
        pg.locator("#pj-switch").click()
        expect(preview).to_have_count(0)
        expect(loc("#pj-save")).to_have_text("保存新版本")
        expect(loc(".pj-package")).to_have_count(2)
        doc, raw = backup(pg)
        assert doc["engine"] == "html" and len(doc["versions"]) == 1
        assert (work / "index.html").read_bytes() in [f["buffer"] for f in payload]
        baseline = doc["versions"][0]["packages"]
        assert {f["sha256"] for f in baseline} == {hashlib.sha256(f["buffer"]).hexdigest() for f in payload}
        act(pg, "versions")
        act(pg, "preview")
        assert_score(pg, 2)
        # Force a real conflict between two independent Chrome pages.
        other = visit(ctx, path, errors)
        act(other, "resume")
        other.locator("#pj-switch").click()
        act(other, "activity")
        act(other, "log")
        other.locator("#pj-note").fill("另一窗口先写入")
        act(other, "record-log")
        points(pg, 9)
        loc("#pj-switch").click()
        expect(loc("#pj-title")).to_contain_text("冲突")
        rescue = download(pg, lambda: act(pg, "rescue"))
        with zipfile.ZipFile(io.BytesIO(rescue)) as z:
            rescued = json.loads(z.read("project.json"))
            draft = rescued["drafts"][0]
            assert b'"reward.points":9' in z.read("objects/" + draft["sha256"])
        pg.once("dialog", lambda dialog: dialog.accept())
        act(pg, "reload-latest")
        pg.locator("#pj-switch").click()
        act(pg, "activity")
        expect(loc("#pj-page")).to_contain_text("另一窗口先写入")
        other.close()
        act(pg, "settings")
        act(pg, "leave")
        act(pg, "open")
        files(
            pg,
            "#pj-archive",
            {"name": "damaged.playproj.zip", "mimeType": "application/zip", "buffer": broken(raw)},
        )
        expect(loc("#pj-message")).to_contain_text("指纹不匹配")
        act(pg, "dismiss")
        expect(loc("#pj-recent [data-pj=resume]")).to_have_count(1)
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as tmp:
            directory = Path(tmp) / "工程"
            for i in range(4):
                file = directory / str(i) / "小狗关.html"
                file.parent.mkdir(parents=True)
                file.write_bytes(GAME + str(i).encode())
            native_drop(ctx.new_cdp_session(pg), loc("#stage-empty"), [directory])
            expect(loc(".pj-scan-row")).to_have_count(4)
            loc("#pj-query").fill("0/小狗关")
            expect(loc(".pj-scan-row:visible")).to_have_count(1)
            act(pg, "choose-none")
            expect(loc("#pj-pick-count")).to_contain_text("3 份")
            act(pg, "scan-next")
            expect(loc("#pj-folder-name")).to_have_text(directory.name)
            act(pg, "confirm-scan")
            pg.locator("#pj-switch").click()
            assert (directory / ".workbench/project.json").is_file()
            assert not (directory / directory.name).exists()
            expect(loc(".pj-version")).to_have_count(3)
            act(pg, "preview")
            assert_score(pg, 2)
            loc("#pj-switch").click()
            act(pg, "settings")
            act(pg, "leave")
            # The root is already watched. Reopening must keep the excluded build excluded.
            act(pg, "resume")
            loc("#pj-switch").click()
            expect(loc(".pj-version")).to_have_count(3)
            act(pg, "settings")
            act(pg, "leave")
        act(pg, "example")
        pg.locator("#pj-switch").click()
        expect(loc(".pj-version")).to_have_count(4)
        act(pg, "preview")
        assert_score(pg, 10)
        loc("#pj-tool-options").locator("..").locator("summary").click()
        loc("#theme-button").click()
        expect(loc("#theme-menu")).to_be_visible()
        loc("[data-theme=paper] .choice").first.click()
        loc("#pj-switch").click()
        if out:
            pg.screenshot(path=out / ("project-paper-" + path.stem + ".png"))
        assert not errors, errors
        return dict(
            blank=True,
            duplicateNames=True,
            concurrentBackup=True,
            checkedBrokenArchive=True,
            directoryDrop=True,
            example=True,
        )
    except Exception:
        print(loc("#pj-message").text_content(), loc("#pj-state").text_content(), errors)
        if out:
            pg.screenshot(path=out / ("entry-failure-" + path.stem + ".png"))
        raise
    finally:
        ctx.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = ProjectBrowser(pw)
        try:
            print(
                json.dumps(
                    [verify(browser, path, args.out) for path in (WORKBENCH, LITE)], ensure_ascii=False
                )
            )
        finally:
            browser.close()

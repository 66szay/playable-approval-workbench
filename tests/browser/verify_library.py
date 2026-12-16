"""Desktop offline knowledge management, import validation, sharing and project workflows."""

import argparse
import io
import json
import hashlib
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from review_test_support import WORKBENCH, APPROVAL_DEMO

HERE = Path(__file__).resolve().parent


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def load_doc(path):
    with zipfile.ZipFile(path) as z:
        assert not z.testzip()
        doc = json.loads(z.read("knowledge.json"))
        for f in doc["files"]:
            if f.get("missing"):
                continue
            blob = z.read("blobs/" + f["sha256"])
            assert digest(blob) == f["sha256"]
            assert len(blob) == f["size"]
        return doc


def grab(page, selector, path):
    with page.expect_download(timeout=35000) as hit:
        page.locator(selector).click()
    hit.value.save_as(path)
    return path


def local_fixture():
    from PIL import Image

    f = io.BytesIO()
    with zipfile.ZipFile(f, "w", zipfile.ZIP_DEFLATED) as z:
        for name, color in [
            ("hud/金币栏.png", "#fc8822"),
            ("hud/头像.png", "#b125a0"),
            ("引导/手指.png", "#fffbbc"),
        ]:
            b = io.BytesIO()
            Image.new("RGBA", (60, 48), color).save(b, "PNG")
            z.writestr("试玩/assets/" + name, b.getvalue())
        z.writestr("试玩/src/game.js", "throw Error('must not run library script');")
        z.writestr("试玩/.env", "ignored")
        z.writestr("试玩/node_modules/private.js", "not distributed")
        z.writestr("试玩/scene/main.scene", '[{"__type__":"cc.Scene"}]')
        z.writestr("试玩/assets/3d/triangle.glb", (HERE / "fixtures/triangle.glb").read_bytes())
        z.writestr("试玩/README.md", "# 组件接线说明\n\n只读展示。")
    return {"name": "试玩.zip", "mimeType": "application/zip", "buffer": f.getvalue()}


def allowed(page):
    page.wait_for_function("document.querySelector('#kb-busy').hidden")
    return page.locator("#kb-message").text_content()


def project_test(browser, path, root):
    page = browser.new_page(offline=True, viewport={"width": 1440, "height": 935}, accept_downloads=True)
    page.set_default_timeout(12000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto(path.as_uri())
    loc = page.locator
    loc("#library-open").click()
    expect(loc("#kb-empty")).to_be_visible()
    loc("#kb-analyze").click()
    loc("#kb-project-files").set_input_files(local_fixture())
    loc("#kb-submit").click()
    expect(loc("#kb-libraries option")).to_have_count(1)
    assert "Cocos" in allowed(page)
    loc("#kb-nav [data-kind=image]").click()
    expect(loc("#kb-grid article")).to_have_count(3)
    expect(loc("#kb-preview .kb-preview")).to_have_attribute("data-status", "ready")
    loc("#kb-grid .kb-check").first.click()
    loc("#kb-grid .kb-check").nth(1).click()
    expect(loc("#kb-selected-view")).to_have_text("已选 2")
    report = json.loads(grab(page, "#kb-manifest", root / "selected.json").read_bytes())
    assert len(report["selected"]) == 2 and len(report["files"]) == 2
    assert report["format"] == "playable-knowledge-selection"
    selected = grab(page, "#kb-share", root / "subset.zip")
    doc = load_doc(selected)
    assert len(doc["entries"]) == 2 and len(doc["files"]) == 2
    with zipfile.ZipFile(grab(page, "#kb-originals", root / "originals.zip")) as z:
        assert len(z.namelist()) == 3
        for f in json.loads(z.read("selection.json"))["files"]:
            assert digest(z.read(f["output"])) == f["sha256"]
    loc("#kb-group").click()
    loc("#kb-entry-name").fill("手动 HUD 组合")
    loc("#kb-entry-kind").select_option("hud")
    loc("#kb-composition-mode").select_option("clip")
    loc("#kb-layer-fps").fill("12")
    loc("#kb-layer-fps").press("Tab")
    expect(loc(".kb-compose-preview canvas")).to_be_visible()
    loc("#kb-composition-mode").select_option("layout")
    expect(loc(".kb-compose-preview .kb-layer")).to_have_count(2)
    expect(loc(".kb-compose-preview .kb-preview")).to_have_attribute("data-status", "ready")
    layer = loc(".kb-compose-preview .kb-layer").first
    layer.scroll_into_view_if_needed()
    box = layer.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    previous = loc("#kb-layer-x").input_value()
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 18, y - 9, steps=5)
    page.mouse.up()
    expect(loc("#kb-layer-x")).not_to_have_value(previous)
    loc("#kb-layer-x").fill("84")
    loc("#kb-layer-x").press("Tab")
    loc("#kb-submit").click()
    expect(loc("#kb-entry-title")).to_have_text("手动 HUD 组合")
    expect(loc("#kb-preview .kb-layer")).to_have_count(2)
    loc("#kb-edit").click()
    expect(loc("#kb-layer-x")).to_have_value("84")
    loc("#kb-entry-note").fill("测试复用说明")
    loc("#kb-submit").click()
    loc("#kb-info").click()
    expect(loc("#kb-properties")).to_contain_text("测试复用说明")
    loc("#kb-manage").click()
    exported = grab(page, "#kb-export-all", root / "saved.playkb.zip")
    current = load_doc(exported)
    assert current["engine"] == "cocos" and current["workflow"]["engine"] == "cocos"
    saved = next(e for e in current["entries"] if e.get("userNote") == "测试复用说明")
    assert saved["preview"]["type"] == "layout" and saved["preview"]["layers"][0]["x"] == 84
    assert not any("node_modules" in f["path"] or ".env" in f["path"] for f in current["files"])
    page.reload()
    loc("#library-open").click()
    expect(loc("#kb-selected-view")).to_have_text("已选 2")
    loc("#kb-search").fill("手动 HUD")
    expect(loc("#kb-grid article")).to_have_count(1)
    loc("#kb-remove").click()
    expect(loc("#kb-grid article")).not_to_have_count(1)
    loc("#kb-manage").click()
    loc("#kb-modal-content summary").click()
    loc("#kb-modal-content details button").first.click()
    loc("#kb-modal-close").click()
    loc("#kb-nav [data-kind=model]").click()
    expect(loc("#kb-preview .kb-preview")).to_have_attribute("data-status", "ready")
    expect(loc("#kb-preview canvas")).to_be_visible()
    loc("#kb-enlarge").click()
    expect(loc("#kb-large-preview .kb-preview")).to_have_attribute("data-status", "ready")
    loc("#kb-full-close").click()
    loc("#kb-workflow").click()
    loc("#kb-project-name").fill("工作流验证")
    loc("#kb-engine").select_option("cocos")
    loc("#kb-scope").select_option("selected")
    output = grab(page, "#kb-submit", root / "workflow.zip")
    with zipfile.ZipFile(output) as z:
        assert set(z.namelist()) == {
            "workflow.py",
            "workflow.json",
            "README.md",
            "knowledge.playkb.zip",
            "design/需求.md",
        }
        assert json.loads(z.read("workflow.json"))["name"] == "工作流验证"
        assert z.read("workflow.py").replace(b"\r\n", b"\n") == (
            HERE.parents[1] / "scripts/kbtools/project_runner.py"
        ).read_bytes().replace(b"\r\n", b"\n")
        z.extractall(root / "generated")
    tool = [sys.executable, "-B", "-X", "utf8", str(root / "generated/workflow.py")]
    for args in [
        ["verify"],
        ["status"],
        ["query", "图片"],
        ["unpack"],
        ["record", "reference-analysis", "design/需求.md"],
    ]:
        result = json.loads(subprocess.check_output(tool + args))
        if args[0] == "verify":
            assert result["entries"] == 2
        if args[0] == "unpack":
            assert result["files"] == 2
        if args[0] == "record":
            assert result["next"] == "pm-confirmation"
    loc("#kb-new").click()
    loc("#kb-project-name").fill("独立新项目")
    loc("#kb-engine").select_option("html")
    loc("#kb-submit").click()
    expect(loc("#kb-libraries option")).to_have_count(2)
    expect(loc("#kb-libraries option:checked")).to_have_text("独立新项目")
    for n in (1, 2):
        loc("#kb-analyze").click()
        loc("#kb-project-files").set_input_files(local_fixture())
        loc("#kb-analysis-dest").select_option("merge")
        loc("#kb-submit").click()
        expect(loc("#kb-project option")).to_have_count(2 + n)
        expect(loc("#kb-libraries option")).to_have_count(2)
        if n == 1:
            loc("#kb-grid .kb-check").first.click()
    expect(loc("#kb-selected-view")).to_have_text("已选 1")
    loc("#kb-overview").click()
    analysis = json.loads(grab(page, "#kb-analysis-export", root / "analysis.json").read_bytes())
    assert len(analysis["projects"]) == 3 and analysis["entries"] >= 14
    assert analysis["blobs"] < analysis["files"] and analysis["restricted"] == 0
    loc("#kb-overview").click()
    loc(".kb-project-row").first.get_by_text("拆为项目库").click()
    expect(loc("#kb-scope option:checked")).to_contain_text("来源")
    loc("#kb-modal-close").click()
    page.reload()
    loc("#library-open").click()
    expect(loc("#kb-selected-view")).to_have_text("已选 1")
    expect(loc("#kb-project option")).to_have_count(4)
    loc("#kb-import-file").set_input_files(selected)
    expect(loc("#kb-libraries option")).to_have_count(3)
    loc("#kb-import-file").set_input_files(selected)
    allowed(page)
    expect(loc("#kb-libraries option")).to_have_count(3)
    # Truncated bodies and unsafe paths must not replace the prior usable copy.
    for bad in ["../escape", "digest", "duplicate", "bad-member"]:
        b = io.BytesIO()
        damaged = json.loads(json.dumps(doc))
        if bad == "bad-member":
            damaged["entries"][0]["members"] = ["unknown"]
        if bad == "duplicate":
            damaged["entries"].append(damaged["entries"][0])
        with zipfile.ZipFile(b, "w") as z, zipfile.ZipFile(selected) as src:
            z.writestr("knowledge.json", json.dumps(damaged))
            if bad == "../escape":
                z.writestr(bad, "1")
            for name in src.namelist():
                if not name.startswith("blobs/"):
                    continue
                raw = src.read(name)
                z.writestr(name, raw if bad != "digest" else raw[:-1] + bytes([255 - raw[-1]]))
        loc("#kb-import-file").set_input_files(
            {"name": "bad.zip", "mimeType": "application/zip", "buffer": b.getvalue()}
        )
        msg = allowed(page)
        assert msg and "已导入" not in msg, (bad, msg)
        expect(loc("#kb-libraries option")).to_have_count(3)
        expect(loc("#kb-grid article")).to_have_count(2)
    # Moving the source should not revoke the imported library's own data.
    selected.rename(root / "moved-test-source.zip")
    page.reload()
    loc("#library-open").click()
    expect(loc("#kb-grid article")).to_have_count(2)
    expect(loc("#kb-preview .kb-preview")).to_have_attribute("data-status", "ready")
    for n in [2, 1, 0]:
        loc("#kb-manage").click()
        loc("#kb-modal .kb-delete").first.click()
        expect(loc("#kb-libraries option")).to_have_count(n)
    expect(loc("#kb-empty")).to_be_visible()
    page.reload()
    loc("#library-open").click()
    expect(loc("#kb-empty")).to_be_visible()
    loc("#kb-close").click()
    loc("#file-input").set_input_files(APPROVAL_DEMO)
    expect(loc("#pause-button")).to_be_enabled()
    loc("#library-open").click()
    loc("#kb-analyze").click()
    loc("#kb-modal-content").get_by_text("读取当前试玩").click()
    loc("#kb-submit").click()
    expect(loc("#kb-libraries option")).to_have_count(1)
    loc("#kb-close").click()
    expect(loc("#pause-button")).to_be_enabled()
    assert not errors, errors
    page.close()
    print(
        "OK",
        path.name,
        "project import, preview, multi-selection, grouping, sharing, workflow execution, persistent changes, deletion, damaged input",
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--html", type=Path)
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        try:
            for workbench in (
                [args.html.resolve()]
                if args.html
                else [WORKBENCH, WORKBENCH.with_name("playable-workbench-lite.html")]
            ):
                with tempfile.TemporaryDirectory() as folder:
                    project_test(browser, workbench, Path(folder))
        finally:
            browser.close()

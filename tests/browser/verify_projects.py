"""Project mode and the original quick-open path in both offline editions."""

import argparse
import tempfile
from contextlib import ExitStack
import hashlib
import io
import json
from pathlib import Path
import zipfile

from playwright.sync_api import sync_playwright, expect
from review_test_support import APPROVAL_DEMO, WORKBENCH, native_file_context

LITE = WORKBENCH.with_name("playable-workbench-lite.html")
GAME = b"\xef\xbb\xbf" + APPROVAL_DEMO.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
DIGEST = hashlib.sha256(GAME).hexdigest()


def button(name):
    return '[data-pj="' + name + '"]'


def wait(page):
    page.wait_for_function("!document.getElementById('pj-dialog').hasAttribute('aria-busy')", timeout=90000)


def act(page, name, index=0):
    scope = "#pj-dialog " if page.locator("#pj-dialog").is_visible() else ""
    page.locator(scope + button(name) + ":visible").nth(index).click()
    wait(page)


def more(page, name, sel=".pj-stage-header"):
    page.locator(sel + " .pj-actions summary").first.click()
    act(page, name)


def files(page, selector, values):
    page.locator(selector).set_input_files(values)
    wait(page)


def download(page, fn):
    with page.expect_download() as got:
        fn()
    return Path(got.value.path()).read_bytes()


def backup(page):
    act(page, "settings")
    data = download(page, lambda: act(page, "backup"))
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        raw = z.read("project.json")
        assert z.read("project.sha256").decode() == hashlib.sha256(raw).hexdigest()
        doc = json.loads(raw)
        for v in doc["versions"]:
            for f in v["packages"]:
                item = z.read("objects/" + f["sha256"])
                assert len(item) == f["size"] and hashlib.sha256(item).hexdigest() == f["sha256"]
        for f in doc["records"] + doc["drafts"]:
            assert hashlib.sha256(z.read("objects/" + f["sha256"])).hexdigest() == f["sha256"]
        return doc, data


def inspect(page, out, name):
    if out:
        page.screenshot(path=out / (name + ".png"))
    return page.locator("#pj-message").text_content()


def points(page, val=None):
    page.locator("[data-work=params]").click()
    control = page.locator('[data-path="reward.points"] input[type=number]').first
    if val is not None:
        control.fill(str(val))
        control.press("Tab")
        expect(page.locator("#params-status")).to_contain_text("已应用")
    return control


def assert_score(page, n):
    game = page.frame_locator("#game-frame")
    game.locator("#collect").click()
    expect(game.locator("#score")).to_have_text(str(n))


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


class ProjectBrowser(ExitStack):
    def __init__(self, pw):
        super().__init__()
        self.pw = pw

    def new_context(self, viewport, **options):
        root = Path(self.enter_context(tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)))
        ctx = native_file_context(self.pw, root / "profile", viewport=viewport)
        ctx.projects = root / "projects"
        ctx.projects.mkdir()
        self.callback(ctx.close)
        return ctx


def visit(ctx, edition, errors):
    page = ctx.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(15000)
    page.add_init_script("""for(const type of ['dragenter','dragover','drop']) {
        window.addEventListener(type, e=>{
          if (!window.awaitingDirectory) return;
          e.preventDefault(); e.stopImmediatePropagation();
          if(type==='drop') e.dataTransfer.items[0].getAsFileSystemHandle().then(h=>window.folder=h);
        },true);
    }""")
    page.goto(edition.as_uri())
    if hasattr(ctx, "projects"):
        page.evaluate("window.awaitingDirectory=window.folderBridge=true")
        route_picker(ctx, page, ctx.projects)
        page.evaluate("window.awaitingDirectory=false")
    expect(page.locator("#project-new")).to_be_visible()
    return page


def exercise(browser, edition, out, previous=None):
    lite = edition == LITE
    source = previous / edition.name if previous else edition
    errors, warnings = [], []
    ctx = browser.new_context(offline=True, accept_downloads=True, viewport={"width": 1440, "height": 940})
    page = visit(ctx, source, errors)
    page.on("dialog", lambda d: (warnings.append(d.message), d.dismiss()))
    loc = page.locator
    label = "lite" if lite else "full"
    name = "同名 / " + label
    try:
        files(page, "#file-input", {"name": "试玩.html", "mimeType": "text/html", "buffer": GAME})
        expect(loc("#pause-button")).to_be_enabled()
        points(page, 7)
        assert_score(page, 7)
        if lite:
            loc("#brush-button").click()
        else:
            loc("[data-work=review]").click()
        loc("#note-text").fill("初始版本的批注")
        loc("#add-note").click()
        loc("#project-menu").click()
        act(page, "convert")
        loc("#pj-name").fill(name)
        act(page, "create")
        page.locator("#pj-switch").click()
        expect(loc("#pj-title")).to_have_text(name)
        expect(loc(".pj-version")).to_have_count(1)
        doc, data = backup(page)
        assert doc["versions"][0]["packages"][0]["sha256"] == DIGEST
        assert len(doc["drafts"]) == 1 and len(doc["records"]) == 1, doc["records"]
        assert "初始版本的批注" in doc["records"][0]["label"]
        act(page, "versions")
        act(page, "preview")
        expect(points(page)).to_have_value("7")
        assert_score(page, 7)
        loc("[data-work=packages]").click()
        loc("#pkg-check").click()
        expect(loc("#pkg-subject")).to_contain_text(DIGEST[:16])
        loc("#pkg-reviewer").fill("自动化测试")
        loc("#pkg-scene-note").fill("只测试练习的退回回执")
        loc("#pkg-param-note").fill("应复验原件")
        report = json.loads(download(page, lambda: loc("#pkg-approval [value=changes]").click()))
        assert report["html_sha256"] == DIGEST
        points(page, 11)
        expect(loc("#pj-state")).to_contain_text("草稿已暂存", timeout=8000)
        loc("#pj-save").click()
        loc("input[id=pj-version-title]").fill("第二版")
        loc("#pj-note").fill("领取数改为 11")
        act(page, "commit-version")
        if not previous:
            assert any(json.loads(f.read_bytes()) == report for f in ctx.projects.glob("*/inbox/*.json"))
        expect(loc("#pj-base")).to_contain_text("第二版")
        expect(points(page)).to_have_value("11")
        assert_score(page, 11)
        loc("#pj-export-cmd summary").click()
        direct = download(page, lambda: loc("#export-game").click())
        loc("#pj-switch").click()
        expect(loc(".pj-version")).to_have_count(2)
        act(page, "activity")
        assert direct == download(page, lambda: act(page, "history-file"))
        act(page, "versions")
        act(page, "tab", 1)
        act(page, "diff")
        expect(loc("#pj-page")).to_contain_text("2 → 11")
        act(page, "back")
        act(page, "tab", 0)
        act(page, "cart")
        loc(".pj-version").first.click()
        act(page, "cart")
        act(page, "basket")
        act(page, "new-delivery")
        loc("input[id=pj-version-title]").fill("跨版本交付")
        act(page, "freeze")
        bundle = download(page, lambda: act(page, "export-delivery"))
        with zipfile.ZipFile(io.BytesIO(bundle)) as pack:
            members = json.loads(pack.read("交付清单.json"))["items"]
            assert len(members) == 2 and len({m["name"] for m in members}) == 2
            assert len({m["versionId"] for m in members}) == 2
            assert all(hashlib.sha256(pack.read(m["name"])).hexdigest() == m["sha256"] for m in members)
            assert any(pack.read(m["name"]) == GAME for m in members)
        act(page, "versions")
        loc(".pj-version").first.click()
        more(page, "fork")
        loc("#pj-branch").fill("单独试验")
        act(page, "commit-version")
        expect(loc(".pj-version")).to_have_count(3)
        assert "单独试验" in loc("#pj-base").text_content()
        more(page, "relation")
        assert loc("#pj-parent option").count() == 4
        act(page, "back")
        loc(".pj-version").filter(has_text="第二版").click()
        more(page, "restore")
        act(page, "recover")
        expect(loc(".pj-version")).to_have_count(4)
        doc, data = backup(page)
        first, second, branch, recovered = doc["versions"]
        assert [v["parentId"] for v in doc["versions"]] == [None, first["id"], first["id"], branch["id"]]
        assert recovered["restoredFrom"] == second["id"]
        assert len(doc["deliveries"]) == 1
        assert not doc["drafts"]
        assert any(r["kind"] == "changes" and r["subject"] == DIGEST for r in doc["records"])
        assert all(r["versionId"] == first["id"] for r in doc["records"])
        review = next(r for r in doc["records"] if r["kind"] == "session")
        assert review["preview"]["sha256"] != DIGEST
        assert any(e.get("file", {}).get("sha256") == hashlib.sha256(direct).hexdigest() for e in doc["log"])
        assert sum(n.startswith("objects/") for n in zipfile.ZipFile(io.BytesIO(data)).namelist()) == len(
            {
                f["sha256"]
                for f in doc["records"]
                + [f for v in doc["versions"] for f in v["packages"]]
                + [r["preview"] for r in doc["records"] if r.get("preview")]
                + [e["file"] for e in doc["log"] if e.get("file")]
            }
        )
        act(page, "check")
        expect(loc("#pj-page")).to_contain_text("原件校验通过")
        act(page, "back")
        act(page, "leave")
        expect(loc("#project-new")).to_be_visible()
        page.reload()
        page.evaluate("window.awaitingDirectory=window.folderBridge=true")
        route_picker(ctx, page, ctx.projects)
        page.evaluate("window.awaitingDirectory=false")
        act(page, "resume")
        page.locator("#pj-switch").click()
        expect(loc(".pj-version")).to_have_count(4)
        act(page, "settings")
        act(page, "archive")
        act(page, "leave")
        expect(loc("#pj-recent [data-pj=resume]")).to_have_count(0)
        act(page, "recent")
        act(page, "resume")
        act(page, "settings")
        act(page, "archive")
        act(page, "leave")
        expect(loc("#pj-recent [data-pj=resume]")).to_have_count(1)
        assert not errors and not warnings, (errors, warnings)
        alt = LITE if not lite else WORKBENCH
        fresh = browser.new_context(
            offline=True, accept_downloads=True, viewport={"width": 1280, "height": 880}
        )
        other = visit(fresh, alt, errors)
        act(other, "open")
        files(
            other, "#pj-archive", {"name": "工程.playproj.zip", "mimeType": "application/zip", "buffer": data}
        )
        act(other, "unpack")
        other.locator("#pj-switch").click()
        expect(other.locator(".pj-version")).to_have_count(4)
        act(other, "preview")
        assert_score(other, 11)
        other.locator("#pj-switch").click()
        saved, again = backup(other)
        assert saved["versions"] == doc["versions"] and doc["records"] == saved["records"]
        assert saved["deliveries"] == doc["deliveries"] and saved["id"] == doc["id"]
        assert not errors, errors
        fresh.close()
        return dict(
            edition=label,
            sourceSha256=hashlib.sha256(source.read_bytes()).hexdigest(),
            targetSha256=hashlib.sha256(alt.read_bytes()).hexdigest(),
            versions=4,
            delivery=len(members),
            preservedBOM=True,
            records=len(doc["records"]),
            crossEditionRecovery=True,
            archives=[len(data), len(again)],
            errors=errors,
        )
    except Exception:
        print(label, inspect(page, out, "fail-" + label), loc("#pj-state").text_content(), errors, warnings)
        raise
    finally:
        ctx.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    parser.add_argument("--previous", type=Path, help="Create backups with a previous distribution and restore them in the current opposite edition")
    args = parser.parse_args()
    if args.previous:
        args.previous = args.previous.resolve()
        for path in (WORKBENCH, LITE):
            old = args.previous / path.name
            if not old.is_file() or old.read_bytes() == path.read_bytes():
                parser.error(f"Expected a different previous build at {old}")
    if args.out:
        args.out.mkdir(exist_ok=True, parents=True)
    with sync_playwright() as playwright:
        browser = ProjectBrowser(playwright)
        try:
            result = [exercise(browser, path, args.out, args.previous) for path in [WORKBENCH, LITE]]
            print(json.dumps(result, ensure_ascii=False, indent=2))
        finally:
            browser.close()

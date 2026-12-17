"""Exercise the private library from file:// without network access or a running server."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import time
from zipfile import ZipFile
import tempfile
from playwright.sync_api import sync_playwright, expect
from review_test_support import WORKBENCH
from verify_library import load_doc, grab


def ready(page, timeout=30000):
    expect(page.locator("#kb-preview .kb-preview")).to_have_attribute(
        "data-status", "ready", timeout=timeout
    )


def select(page, ref, preview=True):
    loc = page.locator
    loc("#kb-search").fill(ref)
    page.wait_for_function(
        "id=>document.querySelector('#kb-grid article[data-current=true]')?.dataset.id===id", arg=ref
    )
    if preview:
        ready(page)


def check_layout(page, out):
    results = []
    for width, height in [
        (1920, 1080),
        (1440, 920),
        (1240, 820),
        (1024, 710),
        (951, 680),
        (950, 760),
        (800, 780),
        (660, 710),
        (390, 844),
        (320, 640),
    ]:
        page.set_viewport_size({"width": width, "height": height})
        page.evaluate("()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))")
        data = page.evaluate("""()=>{
          const q=s=>document.querySelector(s),r=n=>n.getBoundingClientRect();
          const controls=[...document.querySelectorAll('.kb-header button,.kb-dock button,.kb-summary button,.kb-pages button,#kb-libraries,.kb-query select')].filter(n=>n.clientWidth);
          return {
            width:innerWidth,doc:q('#knowledge').scrollWidth-q('#knowledge').clientWidth,
            gridHeight:q('#kb-scroll').clientHeight,
            clipped:controls.filter(n=>r(n).left < -1 || r(n).right > innerWidth+1 || r(n).bottom > innerHeight+1).map(n=>n.id),
            selector:q('#kb-libraries').clientWidth
          }
        }""")
        if width in (390, 1024):
            page.screenshot(path=out / ("layout-" + str(width) + ".png"))
        results.append(data)
    page.set_viewport_size({"width": 1500, "height": 940})
    return results


def open_page(browser, html, errors, requests):
    page = browser.new_page(offline=True, viewport={"width": 1500, "height": 940}, accept_downloads=True)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on(
        "request", lambda r: requests.append(r.url[:180]) if r.url.startswith(("http:", "https:")) else None
    )
    page.on("dialog", lambda d: d.accept())
    page.set_default_timeout(26000)
    page.goto(html.resolve().as_uri(), timeout=120000)
    return page


def verify(browser, library, out, embedded=None, keep=False):
    out.mkdir(parents=True, exist_ok=True)
    with ZipFile(library) as z:
        doc = json.loads(z.read("knowledge.json"))
    assert doc["id"] == "hope"
    counts = Counter(e["kind"] for e in doc["entries"])
    report = {
        "browser": browser.version,
        "source": library.name,
        "counts": counts,
        "entries": len(doc["entries"]),
        "files": len(doc["files"]),
        "projects": len(doc["projects"]),
        "embedded": bool(embedded),
    }
    report["sha256"] = sha256(library.read_bytes()).hexdigest()
    errors, requests = [], []
    start = time.monotonic()
    page = open_page(browser, embedded or WORKBENCH, errors, requests)
    loc = page.locator
    if not embedded:
        loc("#library-open").click()
        expect(loc("#kb-empty")).to_be_visible()
        loc("#kb-import-file").set_input_files(library)
    expect(loc("#kb-grid .kb-open").first).to_be_visible(timeout=150000)
    ready(page)
    report["firstViewSeconds"] = round(time.monotonic() - start, 2)
    expect(loc("#kb-nav [data-kind=all] i")).to_have_text(str(len(doc["entries"])))
    for k, n in counts.items():
        expect(loc('#kb-nav [data-kind="' + k + '"] i')).to_have_text(str(n))
    expect(loc("#kb-project option")).to_have_count(len(doc["projects"]) + 1)
    assert len(doc["projects"]) >= 21 and len(doc["entries"]) >= 4500

    def shot(name):
        page.screenshot(path=out / (name + ".png"))

    page.wait_for_timeout(850)
    shot("library")
    loc("#kb-overview").click()
    expect(loc(".kb-project-row")).to_have_count(len(doc["projects"]))
    shot("overview")
    analysis = json.loads(grab(page, "#kb-analysis-export", out / "analysis.json").read_bytes())
    assert analysis["entries"] == len(doc["entries"]) and analysis["restricted"] >= 77
    report["restricted"] = analysis["restricted"]
    report["layouts"] = check_layout(page, out)
    print("sizes", report["layouts"], flush=True)
    ready(page)
    focused = ["combo-win", "combo-fail", "combo-hud", "combo-download", "combo-finger"]
    for key in focused:
        loc('#kb-grid article[data-id="' + key + '"] .kb-open').click()
        ready(page)
        expect(loc("#kb-preview .kb-composite")).to_be_visible()
        assert loc("#kb-preview .kb-layer").count() == len(
            next(r["preview"]["layers"] for r in doc["entries"] if r["id"] == key)
        )
        if key in ["combo-win", "combo-fail"]:
            loc("#kb-preview .kb-seek").evaluate("s=>{s.value=530;s.dispatchEvent(new Event('input'))}")
        shot(key)
        loc("#kb-select").click()
    expect(loc("#kb-selected-view")).to_have_text("已选 5")
    loc("#kb-workflow").click()
    expect(loc("#kb-engine")).to_have_value("cocos")
    expect(loc("#kb-scope")).to_have_value("selected")
    loc("#kb-modal-close").click()
    report["selection"] = json.loads(grab(page, "#kb-manifest", out / "selection.json").read_bytes())[
        "selected"
    ]
    assert [e["id"] for e in report["selection"]] == focused
    share = grab(page, "#kb-share", out / "selected.playkb.zip")
    selection = load_doc(share)
    ids = {f["id"] for f in selection["files"]}
    assert ids.issuperset(set(doc["policy"]["settlement"] + doc["policy"]["hud"]))
    assert not any(f.get("missing") or f.get("state") == "blocked" for f in selection["files"])
    report["shared"] = {
        "entries": len(selection["entries"]),
        "files": len(ids),
        "current": len(set(doc["policy"]["settlement"] + doc["policy"]["hud"])),
    }
    loc("#kb-clear").click()
    loc("#kb-state").select_option("blocked")
    assert loc("#kb-grid article").count() == sum(r.get("state") == "blocked" for r in doc["entries"])
    expect(loc("#kb-select")).to_be_disabled()
    expect(loc("#kb-resource")).to_be_disabled()
    loc("#kb-state").select_option("missing")
    expect(loc("#kb-preview .kb-preview")).to_have_attribute("data-status", "unavailable")
    expect(loc("#kb-select")).to_be_disabled()
    loc("#kb-reset").click()

    def kind(k):
        loc('#kb-nav [data-kind="' + k + '"]').click()
        ready(page)
        page.wait_for_timeout(300)

    kind("model")
    expect(loc("#kb-preview canvas")).to_be_visible()
    expect(loc("#kb-grid .kb-cover img").first).to_be_visible()
    canvas = loc("#kb-preview canvas")
    before = canvas.screenshot()
    box = canvas.bounding_box()
    x, y = box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 87, y + 46, steps=8)
    page.mouse.up()
    assert before != canvas.screenshot(), "model did not rotate"
    page.mouse.wheel(0, -160)
    loc("#kb-preview").get_by_text("线框", exact=True).click()
    expect(loc("#kb-preview button[aria-pressed=true]")).to_have_text("线框")
    shot("model")
    loc("#kb-grid article").nth(1).hover()
    expect(loc("#kb-grid .kb-hover .kb-preview")).to_have_attribute("data-status", "ready")
    page.mouse.move(30, 30)
    expect(loc("#kb-grid .kb-hover")).to_have_count(0)
    for k in ("spine", "effect", "motion", "image", "module", "case"):
        kind(k)
        if k == "case":
            expect(loc("#kb-preview .kb-paper h3").first).to_contain_text(
                loc("#kb-entry-title").inner_text()
            )
            loc("#kb-preview").get_by_text("查看原文", exact=True).click()
            expect(loc("#kb-preview .kb-source")).to_be_visible()
            loc("#kb-preview").get_by_text("返回案例", exact=True).click()
        if k in ["spine", "effect", "motion"]:
            loc("#kb-preview .kb-seek").evaluate("s=>{s.value=535;s.dispatchEvent(new Event('input'))}")
            expect(loc("#kb-preview .kb-display")).to_have_attribute("data-playing", "false")
        shot(k)
    kind("all")
    report["runtimes"] = []
    sequence = next(r for r in doc["entries"] if r["id"].startswith("sequence-"))
    select(page, sequence["id"])
    assert len(sequence["members"]) == 25
    loc("#kb-preview .kb-seek").evaluate("s=>{s.value=200;s.dispatchEvent(new Event('input'))}")
    first = loc("#kb-preview canvas").screenshot()
    loc("#kb-preview .kb-seek").evaluate("s=>{s.value=630;s.dispatchEvent(new Event('input'))}")
    assert first != loc("#kb-preview canvas").screenshot()
    report["sequenceFrames"] = len(sequence["members"])
    shot("sequence")
    for version in ["3.8", "4.2"]:
        e = next(
            e
            for e in doc["entries"]
            if e["kind"] == "spine"
            and e["preview"]["version"] == version
            and len(e["preview"]["actions"]) >= 2
        )
        select(page, e["id"])
        expect(loc("#kb-preview .kb-fidelity")).to_contain_text("Spine " + version)
        loc("#kb-preview select[aria-label=动作]").select_option(index=1)
        loc("#kb-preview select[aria-label=预览速度]").select_option("0.5×")
        loc("#kb-preview select[aria-label=预览缩放]").select_option("125%")
        loc("#kb-preview .kb-seek").evaluate("s=>{s.value=725;s.dispatchEvent(new Event('input'))}")
        expect(loc("#kb-preview .kb-display")).to_have_attribute("data-playing", "false")
        loc("#kb-preview").get_by_text("重播", exact=True).click()
        expect(loc("#kb-preview .kb-display")).to_have_attribute("data-playing", "true")
        report["runtimes"].append(loc("#kb-preview .kb-fidelity").inner_text())
        shot("spine-" + version)
    loc("#kb-reset").click()
    loc("#kb-overview").click()
    loc(".kb-project-row").filter(has_text="订单合成").first.get_by_text("筛选").click()
    assert int(loc("#kb-nav [data-kind=all] i").inner_text()) > 10
    loc("#kb-reset").click()
    loc("#kb-workflow").click()
    loc("#kb-scope").select_option("filter")
    loc("#kb-modal-close").click()
    if embedded:
        loc("#kb-manage").click()
        with tempfile.TemporaryDirectory() as folder:
            with page.expect_download(timeout=115000) as hit:
                loc("#kb-export-all").click()
            raw = Path(folder) / "full.zip"
            hit.value.save_as(raw)
            assert sha256(raw.read_bytes()).hexdigest() == report["sha256"]
            report["exactEmbeddedExport"] = True
        loc("#kb-manage").click()
        loc(".kb-delete").first.click()
        expect(loc("#kb-empty")).to_be_visible()
        loc("#kb-seed-restore").click()
        ready(page)
        report["restoredSeed"] = True
    page.close()
    other = open_page(browser, WORKBENCH.with_name("playable-workbench-lite.html"), errors, requests)
    other.locator("#library-open").click()
    expect(other.locator("#kb-empty")).to_be_visible()
    other.locator("#kb-import-file").set_input_files(share)
    ready(other)
    expect(other.locator("#kb-nav [data-kind=all] i")).to_have_text(str(len(selection["entries"])))
    for key in focused:
        select(other, key)
        expect(other.locator("#kb-preview .kb-composite")).to_be_visible()
    other.locator("#kb-select").click()
    other.reload()
    other.locator("#library-open").click()
    ready(other)
    expect(other.locator("#kb-selected-view")).to_have_text("已选 1")
    other.close()
    report.update(pageErrors=errors, externalRequests=requests)
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    assert not errors and not requests, (errors, requests)
    assert all(not r["clipped"] and r["doc"] <= 1 and r["selector"] > 30 for r in report["layouts"]), (
        report["layouts"]
    )
    print("OK", report["shared"], report["runtimes"], report["firstViewSeconds"], flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--library", type=Path, required=True)
    p.add_argument("--embedded", type=Path)
    p.add_argument("--out", type=Path, required=True)
    args = p.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        try:
            verify(browser, args.library.resolve(), args.out.resolve(), args.embedded)
        finally:
            browser.close()

"""Run passive local analysis of the input projects, without opening them as games."""

import argparse
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
import json
from playwright.sync_api import sync_playwright, expect
from review_test_support import WORKBENCH
from verify_library import grab, load_doc
from verify_hope_library import ready, select


def check(html, out, inputs):
    out.mkdir(parents=True, exist_ok=True)
    errors = []
    requests = []
    summary = {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        page = browser.new_page(
            offline=True, viewport={"width": 1460, "height": 914}, accept_downloads=True
        )
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on(
            "request",
            lambda r: requests.append(r.url[:150]) if r.url.startswith(("http:", "https:")) else None,
        )
        page.on("dialog", lambda d: d.accept())
        page.set_default_timeout(18000)
        page.goto(html.as_uri())
        loc = page.locator
        loc("#library-open").click()
        expect(loc("#kb-empty")).to_be_visible()
        with TemporaryDirectory() as tmp:
            for number, (key, path, engine) in enumerate(inputs, 1):
                loc("#kb-analyze").click()
                loc("#kb-folder-files" if path.is_dir() else "#kb-project-files").set_input_files(path)
                loc("#kb-analysis-name").fill("分析 · " + key)
                loc("#kb-submit").click()
                expect(loc("#kb-libraries option")).to_have_count(number, timeout=90000)
                loc("#kb-manage").click()
                data = load_doc(grab(page, "#kb-export-all", Path(tmp) / (key + ".zip")))
                counts = Counter(e["kind"] for e in data["entries"])
                summary[key] = {
                    "engine": data["engine"],
                    "basis": data["provenance"].get("basis"),
                    "files": len(data["files"]),
                    "entries": len(data["entries"]),
                    "byKind": counts,
                    "embedded": data["analysis"]["embedded"],
                    "unresolved": data["analysis"]["unresolvedCount"],
                }
                print(key, summary[key], flush=True)
                assert data["engine"] == engine, (key, data["engine"])
                assert counts["image"] >= 20
                if key == "brick" or key == "cake-assets":
                    assert counts["spine"] >= 2
                    entries = [e for e in data["entries"] if e["kind"] == "spine"]
                    for e in entries:
                        select(page, e["id"])
                        expect(loc("#kb-preview .kb-fidelity")).to_contain_text("Spine 4.2")
                        loc("#kb-preview .kb-seek").evaluate(
                            "s=>{s.value=480;s.dispatchEvent(new Event('input'))}"
                        )
                    page.screenshot(path=out / (key + "-spine.png"))
                    loc("#kb-reset").click()
                if key == "cake-assets":
                    assert counts["model"] >= 28 and counts["motion"] >= 1
                    for kind in ("model", "motion"):
                        loc('#kb-nav [data-kind="' + kind + '"]').click()
                        ready(page)
                        expect(loc("#kb-preview canvas")).to_be_visible()
                        if kind == "model":
                            expect(loc("#kb-grid article .kb-cover img").first).to_be_visible(timeout=15000)
                        page.screenshot(path=out / (key + "-" + kind + ".png"))
                if key == "rv-html":
                    assert counts["image"] >= 90 and counts["audio"] >= 5
                assert not page.locator("#game-frame[srcdoc]").count()
        browser.close()
    assert not errors and not requests, (errors, requests)
    (out / "report.json").write_text(
        json.dumps(
            {"inputs": summary, "pageErrors": errors, "requests": requests}, ensure_ascii=False, indent=2
        ),
        encoding="utf8",
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--html", default=WORKBENCH, type=Path)
    for name in ("rv-html", "brick", "cake", "cake-assets"):
        parser.add_argument("--" + name, type=Path)
    args = parser.parse_args()
    inputs = [
        (key, path.resolve(), engine)
        for key, path, engine in [
            ("rv-html", args.rv_html, "html"),
            ("brick", args.brick, "html"),
            ("cake", args.cake, "cocos"),
            ("cake-assets", args.cake_assets, "cocos"),
        ]
        if path
    ]
    if not inputs:
        parser.error("Choose at least one project")
    check(args.html.resolve(), args.out.resolve(), inputs)

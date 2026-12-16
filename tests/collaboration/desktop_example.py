"""Exercise the delivered example ZIP independently from the native verifier."""

import hashlib
import json
import tempfile
import zipfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[2]
out = root / "evidence" / "v21"
proof = json.loads((out / "live-verification.json").read_bytes())
bundle = out / "live-example.zip"
archive = next(f for f in proof["artifacts"] if f["kind"] == "zip")
assert hashlib.sha256(bundle.read_bytes()).hexdigest() == archive["sha256"]
assert (
    proof["plan"]["exporterSha256"] == json.loads((root / "distribution/release.json").read_bytes())["sha256"]
)
html = {f["name"]: f for f in proof["artifacts"] if f["kind"] == "html"}
assert len(html) == 2
summary = []
with (
    tempfile.TemporaryDirectory(prefix="wb-pair-") as scratch,
    zipfile.ZipFile(bundle) as z,
    sync_playwright() as pw,
):
    assert z.testzip() is None and set(z.namelist()) == set(html)
    browser = pw.chromium.launch(channel="chrome", headless=True)
    for i, (name, info) in enumerate([("原始练习", None), *html.items()]):
        path = Path(scratch) / ("示例" + str(i) + ".html")
        data = z.read(name) if info else (root / "examples/approval-demo.html").read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if info:
            assert digest == info["sha256"] and info["approval"] == "pending"
        path.write_bytes(data)
        context = browser.new_context(
            offline=True, service_workers="block", viewport={"width": 390, "height": 780}, has_touch=True
        )
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error, errors=errors: errors.append(str(error)))
        page.goto(path.as_uri())
        score = page.locator("#score")
        values = []
        for n in range(3):
            if n:
                page.locator("#collect").tap()
            expect(score).to_have_text(str(n * (7 if info else 2)))
            values.append(int(score.inner_text()))
        assert not errors, errors
        page.screenshot(path=out / f"points-{i}.png")
        summary.append({"file": name, "points": values, "sha256": digest, "offline": True, "errors": errors})
        context.close()
    browser.close()
(out / "clicked.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
print(summary)

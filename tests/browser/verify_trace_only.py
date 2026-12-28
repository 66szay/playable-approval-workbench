"""Offline regression for trace-only seeks and gaps between local presentation points."""

import argparse
import hashlib
import io
import json
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT, WORKBENCH, annotation_image, live_frame, read_export

# A visible video has no local state driver. The same button is moved through
# alternating trace-only and ordinary DOM intervals with different identities.
GAME = b"""<!doctype html><style>
body{margin:0;background:#182635}
button{position:fixed;inset:20%;border:0;color:#fff;font:22px sans-serif}
video{position:fixed;width:10px;height:10px;left:0;top:0}
</style><video id="clip"></video><button id="token"></button>
<script>
window.step=0; window.ticks=0;
function show(){
  clip.hidden=step%2===1;
  token.dataset.reviewName='Phase '+step;
  token.textContent='Phase '+step;
  token.style.background=step===1?'#19bd54':step===3?'#2063ee':'#e62b71';
}
token.onclick=()=>{step++;show()};
function tick(){ticks++; requestAnimationFrame(tick)}
show();tick();
</script>"""

OBSERVE = """() => {
  window.points=[];window.probes=0;
  new MutationObserver(records=>{
    for (const r of records) for (const el of r.addedNodes)
      if(el.id==='replay-candidate') probes++;
  }).observe(document.body,{subtree:true,childList:true});
  addEventListener('message',({source,data})=>{
    if(source!==document.querySelector('#game-frame')?.contentWindow||data?.type!=='recordedFrame')return;
    const p=data.payload;
    points.push({id:p.serial,ms:p.metrics.elapsedMs,local:p.localState||null,trace:p.trace,stop:p.stop});
  });
}"""

SEEK = """async ms=>{
  const seek=document.querySelector('#timeline-seek'),screen=document.querySelector('#timeline-screen');
  const view=document.querySelector('#viewport-preview');
  seek.value=ms;
  const start=performance.now(),timeline=[];
  function sample(stage){
    timeline.push({stage,ms:Math.round((performance.now()-start)*10)/10,
      opacity:getComputedStyle(view).opacity,method:screen.dataset.method||null,
      rendered:screen.dataset.rendered||null,serial:document.querySelector('#timeline-image').dataset.serial});
  }
  seek.dispatchEvent(new Event('input',{bubbles:true}));
  sample('input');
  for(let i=1;i<=6;i++){await new Promise(requestAnimationFrame);sample('raf'+i)}
  return timeline;
}"""


def load(page, name):
    page.locator("#file-input").set_input_files(
        {"name": name, "mimeType": "text/html", "buffer": GAME}
    )
    expect(page.locator("#file-name")).to_have_text(name)
    page.wait_for_function("points.length >= 4")
    return live_frame(page)


def check_no_probe(page):
    expect(page.locator("#replay-candidate")).to_have_count(0)
    assert page.evaluate("probes") == 0, (
        "a replay candidate was created and removed during scrubbing"
    )


def scrub(page):
    box = page.locator("#timeline-seek").bounding_box()
    y = box["y"] + box["height"] / 2
    page.mouse.move(box["x"] + 8, y)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] - 9, y, steps=12)
    page.mouse.up()
    page.wait_for_timeout(180)
    check_no_probe(page)


def trace_only(page, out, edition):
    frame = load(page, "trace-only.html")
    loc = page.locator
    expect(loc("#timeline-play")).to_be_disabled()
    loc("#timeline-seek").hover()
    expect(loc("#timeline-hint")).to_be_visible()
    expect(loc("#timeline-hint canvas")).to_be_hidden()
    expect(loc("#timeline-hint img")).to_be_hidden()
    first = page.evaluate("points[0]")
    timing = page.evaluate(SEEK, first["ms"])
    expect(loc("#timeline-screen")).to_have_attribute("data-method", "unavailable")
    expect(loc("#viewport-preview")).to_have_css("opacity", "0")
    assert loc("#timeline-screen").get_attribute("data-rendered") is None
    assert loc("#timeline-screen").get_attribute("data-wait")
    page.mouse.move(1, 1)
    loc("#timeline-screen").screenshot(path=out / f"{edition}-trace.png")
    assert page.evaluate("points.every(p=>p.trace && !p.local)")
    frozen = frame.evaluate("ticks")
    scrub(page)
    expect(loc("#timeline-screen")).to_have_attribute("data-method", "unavailable")
    expect(loc("#timeline-restore")).to_be_enabled()
    expect(loc("#viewport-preview")).to_have_css("opacity", "0")
    loc("#timeline-image").click()
    if edition == "full":
        expect(loc("#history-values")).to_be_hidden()
        expect(loc(".history-box")).to_have_count(0)
    else:
        loc("#brush-button").click()
    loc("#note-text").fill("No local picture")
    loc("#add-note").click()
    row = next(r for r in read_export(page)["sessions"][0]["records"] if r.get("text") == "No local picture")
    assert row["frameSource"] == "recording" and row["recordedFrame"]
    assert "screenshot" not in row and row["screenshotOmitted"] == "state-only"
    check_no_probe(page)
    assert frame.evaluate("[ticks,step]") == [frozen, 0]
    loc("#timeline-live").click()
    expect(loc("#viewport-preview")).to_have_css("opacity", "1")
    assert frame.evaluate("[ticks,step]") == [frozen, 0]
    return {
        "firstInput": timing,
        "probes": page.evaluate("probes"),
        "points": page.evaluate("points.length"),
    }


def mixed(page, out, edition):
    game = load(page, "mixed.html")
    loc = page.locator
    for step in range(1, 5):
        prev = page.evaluate("points.at(-1).id")
        game.locator("#token").click()
        expect(game.locator("#token")).to_have_text(f"Phase {step}")
        page.wait_for_function(
            "([id,local])=>points.length>5 && points.slice(-5).every(p=>p.id>id && !!p.local===local)",
            arg=[prev, bool(step % 2)],
        )
    loc("#pause-button").click()
    page.wait_for_function("points.at(-1).stop")
    frozen = game.evaluate("ticks")
    points = page.evaluate("points")
    groups = []
    for point in points:
        if not groups or point["local"] != groups[-1][-1]["local"]:
            groups.append([])
        groups[-1].append(point)
    assert [g[0]["local"] for g in groups] == [None, "2d", None, "2d", None], groups
    lead, first, gap, second, tail = groups
    expect(loc("#timeline-play")).to_be_enabled()
    scrub(page)
    expect(loc("#timeline-screen")).to_have_attribute("data-method", "2d")
    checks = []
    for request, target, phase in (
        (lead[0], first[0], 1),
        (gap[-1], second[0], 3),
        (gap[0], first[-1], 1),
        (tail[-1], second[-1], 3),
    ):
        page.evaluate(SEEK, request["ms"])
        screen = loc("#timeline-screen")
        expect(screen).to_have_attribute("data-rendered", str(target["id"]))
        expect(screen).to_have_attribute("data-method", "2d")
        expect(loc("#timeline-seek")).to_have_value(str(target["ms"]))
        check_no_probe(page)
        filename = f"{edition}-snap-{request['id']}.png"
        png = screen.screenshot(path=out / filename)
        image = Image.open(io.BytesIO(png)).convert("RGB")
        r, g, b = image.getpixel((image.width // 3, image.height // 3))
        assert (g > 155 and b < 120) if phase == 1 else (b > 205 and g < 145), (
            r,
            g,
            b,
            phase,
        )
        note = f"gap {request['id']} phase {phase}"
        if edition == "full":
            loc("#timeline-image").click()
            expect(loc("#history-name")).to_have_text(f"Phase {phase}")
            loc("#attach-object").check()
        elif loc("#lite-note").is_hidden():
            loc("#brush-button").click()
        loc("#note-text").fill(note)
        loc("#add-note").click()
        checks.append(
            {
                "requested": request["id"],
                "target": target["id"],
                "ms": target["ms"],
                "phase": phase,
                "note": note,
                "screenshot": filename,
                "rgb": [r, g, b],
            }
        )
    exported = read_export(page)["sessions"][0]["records"]
    for case in checks:
        row = next(r for r in exported if r.get("text") == case["note"])
        assert (
            row["recordedFrame"] == case["target"] and row["elapsedMs"] == case["ms"]
        ), row
        assert row["frameSource"] == "recording"
        image = annotation_image(row)
        rgb = image.getpixel((image.width // 3, image.height // 3))
        assert max(abs(x - y) for x, y in zip(rgb, case["rgb"])) < 12, (rgb, case["rgb"])
        if edition == "full":
            assert row["target"]["history"]["recordedFrame"] == case["target"]
            assert row["target"]["name"] == f"Phase {case['phase']}"
    loc("#timeline-live").click()
    assert game.evaluate("[ticks,step]") == [frozen, 4]
    check_no_probe(page)
    return {
        "intervals": [len(g) for g in groups],
        "checks": checks,
        "probes": page.evaluate("probes"),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=ROOT / "evidence/local-scrub/trace")
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    report = {"offline": True, "editions": {}}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        report["browser"] = browser.version
        try:
            for edition, path in [
                ("full", WORKBENCH),
                ("lite", WORKBENCH.with_name("playable-workbench-lite.html")),
            ]:
                results = {"sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
                report["editions"][edition] = results
                for test in (trace_only, mixed):
                    page = browser.new_page(
                        offline=True, viewport={"width": 1440, "height": 960}
                    )
                    page.set_default_timeout(9000)
                    errors = []
                    page.on("pageerror", lambda e, log=errors: log.append(str(e)))
                    page.goto(path.as_uri())
                    page.evaluate(OBSERVE)
                    result = test(page, out, edition)
                    results[test.__name__] = result
                    print(edition, test.__name__, result, flush=True)
                    assert not errors, errors
                    page.close()
        finally:
            browser.close()
            (out / "report.json").write_text(
                json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8"
            )
    for result in report["editions"].values():
        assert all(s["opacity"] == "0" for s in result["trace_only"]["firstInput"]), (
            result["trace_only"]
        )


if __name__ == "__main__":
    main()

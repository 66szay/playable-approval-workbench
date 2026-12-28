"""Check cached DOM styles and Canvas history across live renderer changes."""

import argparse
import hashlib
import json
from pathlib import Path

from PIL import ImageColor
from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT, WORKBENCH, live_frame
from verify_state_2d import MEASURE, screenshot

# Four quadrants exercise independent invalidation paths. The score changes on
# every tick, but only data-mode affects a selector. The canvas disappears in
# the third state and returns in the fourth, without reloading the game.
GAME = b"""<!doctype html><style>
body{margin:0;overflow:hidden}
#board{display:grid;grid-template-columns:50% 50%;grid-template-rows:50% 50%;height:100vh}
#cells{display:grid;grid-template-columns:repeat(11,1fr);grid-template-rows:repeat(11,1fr)}
#cells i{background:#296eda}
#cells.warm i{background:#e97d25}
#tile.hot + #cells i{background:#cf538d}
#board:has(.hot) #badge::after{background:#568442}
#badge{position:relative}
#badge::after{content:"";position:absolute;inset:0;background:#9e49bc}
#badge[data-mode="on"]::after{background:#b0d830}
#stage{background:#895c3c}
canvas{display:block;width:100%;height:100%}
</style>
<div id="board">
  <div id="tile"></div><div id="cells"></div>
  <div id="badge"></div><div id="stage"></div>
</div>
<script>
const board = document.querySelector('#board'), tile = document.querySelector('#tile');
const cells = document.querySelector('#cells'), badge = document.querySelector('#badge');
const stage = document.querySelector('#stage');
for(let i=0;i<121;i++) cells.append(document.createElement('i'));
const canvas = document.createElement('canvas');
canvas.width = canvas.height = 64;
const ctx = canvas.getContext('2d');
window.step = 0;
window.ticks = 0;
function draw(){
  tile.style.backgroundColor = ['#b23540','#2dc591','#e5b332','#5a4189'][step];
  tile.classList.toggle('hot', step===1);
  cells.classList.toggle('warm', step===3);
  badge.dataset.mode = step===3 ? 'on' : 'off';
  if(step===2) canvas.remove();
  else {
    if(!canvas.isConnected) stage.append(canvas);
    ctx.fillStyle = ['#15afc5','#fa5023',null,'#6559e2'][step];
    ctx.fillRect(0,0,64,64);
  }
}
function tick(){
  board.dataset.score = String(++ticks);
  requestAnimationFrame(tick);
}
tile.addEventListener('click',()=>{step++;draw()});
draw(); tick();
</script>"""

PHASES = [
    ("mixed-2d", ("#b23540", "#296eda", "#9e49bc", "#15afc5")),
    ("mixed-2d", ("#2dc591", "#cf538d", "#568442", "#fa5023")),
    ("large-dom", ("#e5b332", "#296eda", "#9e49bc", "#895c3c")),
    ("mixed-2d", ("#5a4189", "#e97d25", "#b0d830", "#6559e2")),
]

OBSERVE = """() => {
  window.points=[];
  addEventListener('message',({source,data})=>{
    if(source!==document.querySelector('#game-frame')?.contentWindow ||
       data?.type!=='recordedFrame') return;
    const p=data.payload;
    points.push({serial:p.serial,ms:p.metrics.elapsedMs,profile:p.profile,
      method:p.localState,stop:p.stop,stateOnly:p.stateOnly});
  });
}"""

LIVE = """() => ({
  step, ticks, time:performance.now(),
  tile:tile.style.backgroundColor, cells:cells.className, badge:badge.dataset.mode,
  canvas:[...ctx.getImageData(32,32,1,1).data]
})"""


def check_colors(image, phase):
    colors = [
        image.getpixel((image.width * x // 4, image.height * y // 4))
        for y in (1, 3)
        for x in (1, 3)
    ]
    for actual, color in zip(colors, PHASES[phase][1]):
        expected = ImageColor.getrgb(color)
        assert max(abs(a - b) for a, b in zip(actual, expected)) <= 3, (
            phase,
            actual,
            expected,
            colors,
        )
    return colors


def verify(page, edition, out):
    page.evaluate(OBSERVE)
    page.locator("#file-input").set_input_files(
        {"name": "layers.html", "mimeType": "text/html", "buffer": GAME}
    )
    expect(page.locator("#file-name")).to_have_text("layers.html")
    game = live_frame(page)
    expect(game.locator("#cells i")).to_have_count(121)
    targets = []
    for phase, (profile, _) in enumerate(PHASES):
        if phase:
            game.locator("#tile").click()
            game.wait_for_function("value=>step===value", arg=phase)
        after = page.evaluate("points.at(-1)?.serial || 0")
        # Use two running samples to exercise warmed entries as well as the
        # first refresh after a mutation. Pausing forces a separate full read.
        page.wait_for_function(
            """id=>points.length>=2 && points.slice(-2).every(p=>p.serial>id)""",
            arg=after,
        )
        pair = page.evaluate("points.slice(-2)")
        assert all(
            p.get("profile") == profile
            and p.get("method") == "2d"
            and p["stateOnly"]
            and not p["stop"]
            for p in pair
        ), (phase, pair)
        targets.append(pair[0])

    page.locator("#pause-button").click()
    page.wait_for_function("points.at(-1).stop")
    expect(page.locator("#pause-label")).to_have_text("继续")
    paused = game.evaluate(LIVE)
    assert paused["step"] == 3
    live = check_colors(screenshot(page, out / f"{edition}-paused.png"), 3)
    checks = []
    for phase, target in enumerate(targets):
        rendered = page.evaluate(MEASURE, [target])[0]
        assert rendered["method"] == "2d", rendered
        expect(page.locator("#timeline-image")).to_have_attribute(
            "data-serial", str(target["serial"])
        )
        expect(game.locator("[data-review-state]")).to_have_count(1)
        image = screenshot(page, out / f"{edition}-history-{phase}.png", history=True)
        checks.append({**target, "colors": check_colors(image, phase)})
        assert game.evaluate(LIVE) == paused
        expect(page.locator("#replay-candidate")).to_have_count(0)

    page.locator("#timeline-live").click()
    expect(game.locator("[data-review-state]")).to_have_count(0)
    expect(page.locator("#pause-label")).to_have_text("继续")
    assert game.evaluate(LIVE) == paused
    returned = check_colors(screenshot(page, out / f"{edition}-returned.png"), 3)
    assert live == returned
    page.locator("#pause-button").click()
    game.wait_for_function("n=>ticks>n+2", arg=paused["ticks"])
    assert game.evaluate("step") == 3
    return {"history": checks, "paused": paused, "returned": returned, "resumed": True}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=ROOT / "evidence/adaptive-2d/cache")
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
                page = browser.new_page(
                    offline=True, viewport={"width": 1440, "height": 940}
                )
                page.set_default_timeout(12000)
                errors = []
                page.on("pageerror", lambda error, log=errors: log.append(str(error)))
                page.goto(path.as_uri())
                entry = {
                    "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                    "errors": errors,
                }
                report["editions"][edition] = entry
                entry.update(verify(page, edition, out))
                page.close()
                assert not errors, errors
                print(edition, [p["profile"] for p in entry["history"]], flush=True)
        finally:
            browser.close()
            (out / "report.json").write_text(
                json.dumps(report, indent=2, ensure_ascii=False), encoding="utf8"
            )


if __name__ == "__main__":
    main()

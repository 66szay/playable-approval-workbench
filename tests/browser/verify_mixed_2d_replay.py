"""Check a mixed DOM/Canvas scene in both editable and picture-only history."""

import argparse
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT, WORKBENCH, live_frame
from verify_pair_replay import OBSERVE_PAIR, screenshot
from verify_state_2d import MEASURE, OBSERVE

# The HUD comes before the first canvas. Both must stay above the opaque
# bitmap, even when the picture fallback composites two separate DOM layers.
GAME = """<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden}
body{position:fixed;inset:0;background:#101020}
body::before{
  content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;
  background-image:linear-gradient(to bottom,rgba(240,50,0,.24),
    rgba(80,0,255,.35) 43%,rgba(255,210,100,.2)),
    url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNUK1rFwMDAxAAGAA6+AUamaCd/AAAAAElFTkSuQmCC");
}
#hud,#customer,#board{position:absolute;left:20%;width:60%}
#hud{top:5%;height:12%}
#customer{top:20%;height:30%}
#board{top:53%;height:28%}
button{position:absolute;inset:0;border:0;padding:0;width:100%;height:100%}
#fx{position:fixed;inset:0;pointer-events:none;z-index:100}
</style>
<body><header id="hud"></header><canvas id="customer" width="64" height="64"></canvas>
<div id="board"></div><div id="fx"></div>
<!--unsupported-->
<script type="application/json" id="playable-workbench">{"version":1,"nodes":[
  {"id":"scene","name":"游戏","selector":"body"},
  {"id":"hud","name":"状态栏","selector":"#hud","parentId":"scene"},
  {"id":"customer","name":"顾客","selector":"#customer","parentId":"scene"},
  {"id":"board","name":"棋子层","selector":"#board","parentId":"scene"},
  {"id":"fx","name":"点击光效","selector":"#fx","parentId":"scene"}
]}</script>
<script>
const entries = JSON.parse(document.getElementById('playable-workbench').textContent).nodes;
window.playableReviewScene = {
  nodes: () => entries,
  inspect(id) {
    const item = entries.find(n => n.id === id);
    const {x,y,width:w,height:h} = document.querySelector(item.selector).getBoundingClientRect();
    return {...item, bounds:{x,y,w,h}};
  },
  pick(x,y) { return document.elementFromPoint(x,y).closest('#board')?.id || null; },
  transform() {}
};
const stage = document.querySelector('#board');
const output = document.querySelector('#customer').getContext('2d');
const buffer = document.createElement('canvas');
buffer.width = buffer.height = 64;
const ctx = buffer.getContext('2d');
window.turn = 0;
function render() {
  document.querySelector('#hud').style.backgroundColor = turn ? '#1364cc' : '#f4c122';
  ctx.fillStyle = turn ? '#75d832' : '#e1444c';
  ctx.fillRect(8,8,48,48);
  output.clearRect(0,0,64,64);
  output.drawImage(buffer,0,0);
  const piece = document.createElement('button');
  piece.dataset.id = String(turn);
  piece.setAttribute('aria-label', turn ? 'B2 橙子' : 'A1 苹果');
  piece.style.backgroundColor = turn ? '#ff8120' : '#25b5ce';
  piece.onclick = () => { turn++; render(); };
  stage.replaceChildren(piece);
}
render();
function tick(){requestAnimationFrame(tick)}
tick();
</script>"""

LIVE = """() => ({
  turn, time:performance.now(), tile:stage.firstChild.dataset.id,
  color:[...output.getImageData(32,32,1,1).data]
})"""


def pause(page):
    before = page.evaluate("samples.at(-1)?.serial || 0")
    page.locator("#pause-button").click()
    expect(page.locator("#pause-label")).to_have_text("继续")
    page.wait_for_function(
        "id=>samples.at(-1)?.stop && samples.at(-1).serial>id", arg=before
    )
    return page.evaluate("samples.at(-1)")


def colors(page, out, name, live=True):
    image = screenshot(page, out, name, live)
    return {
        key: image.getpixel((image.width // 2, image.height * y // 100))
        for key, y in [("hud", 11), ("customer", 35), ("piece", 67), ("background", 92)]
    }


def check_colors(observed, expected):
    for key, color in expected.items():
        assert max(abs(a - b) for a, b in zip(color, observed[key], strict=True)) <= 4, (
            key,
            expected,
            observed,
        )


def verify(page, host, out, fallback):
    mode = "picture" if fallback else "editable"
    page.goto(host.as_uri())
    page.evaluate(OBSERVE)
    page.evaluate(OBSERVE_PAIR)
    source = GAME
    if fallback:
        # Form controls are excluded from editable history. Keep the test
        # field outside the image without using display:none (which skips it).
        source = GAME.replace(
            "<!--unsupported-->",
            '<input style="position:absolute;left:-200px;width:10px" readonly>',
        )
    page.locator("#file-input").set_input_files(
        {"name": mode + ".html", "mimeType": "text/html", "buffer": source.encode()}
    )
    expect(page.locator("#timeline-prev")).to_be_enabled()
    game = live_frame(page)
    expect(game.locator("#board button")).to_have_attribute("data-id", "0")
    first = pause(page)
    original = colors(page, out, mode + "-original")
    check_colors(
        original,
        {"hud": (244, 193, 34), "customer": (225, 68, 76), "piece": (37, 181, 206)},
    )
    initial = page.evaluate("id=>pairIndices[id]", first["serial"])
    button = next(n for n in initial if n.get("parentId") == "board")
    box = page.locator("#game-frame").bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] * 0.67
    page.mouse.click(x, y)
    expect(page.locator("#object-name")).to_have_text("A1 苹果")
    expect(page.locator("#tree-list .primary-selection .tree-item")).to_have_attribute(
        "data-node-id", str(button["id"])
    )
    expect(page.locator("#transform-form")).to_be_hidden()
    expect(page.locator("#live-pick-hint")).to_be_visible()
    page.keyboard.down("Alt")
    try:
        page.mouse.click(x, y)
    finally:
        page.keyboard.up("Alt")
    expect(page.locator("#object-name")).to_have_text("棋子层")
    assert game.evaluate("turn") == 0
    page.locator("#pause-button").click()
    expect(page.locator("#pause-label")).to_have_text("暂停")
    game.locator("#board button").click()
    expect(game.locator("#board button")).to_have_attribute("data-id", "1")
    latest = pause(page)
    assert latest["serial"] > first["serial"]
    paused = game.evaluate(LIVE)
    current = colors(page, out, mode + "-latest")
    check_colors(
        current,
        {"hud": (19, 100, 204), "customer": (117, 216, 50), "piece": (255, 129, 32)},
    )

    target = first["serial"]
    assert page.evaluate(MEASURE, [first])[0]["method"] == "2d"
    expect(page.locator("#timeline-image")).to_have_attribute(
        "data-serial", str(target)
    )
    shown = page.evaluate("id=>pairShows[id]", target)
    replay = colors(page, out, mode + "-history", live=False)
    check_colors(replay, original)
    assert shown["picture"] == fallback and shown["editable"] != fallback, shown
    expect(game.locator("[data-review-state]")).to_have_count(0 if fallback else 1)
    rows = page.evaluate("id=>pairIndices[id]", target)
    piece = next(n for n in rows if n.get("parentId") == "board")
    assert piece["name"] == "A1 苹果", piece
    if not fallback:
        assert piece["id"] in shown["editableIds"], shown
    rect = page.locator("#timeline-image").bounding_box()
    page.mouse.click(rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] * 0.67)
    expect(page.locator("#history-name")).to_have_text(piece["name"])
    expect(page.locator(".history-box.primary-box")).to_have_attribute(
        "data-node-id", str(piece["id"])
    )
    if not fallback:
        expect(page.locator("#history-edit-label")).to_have_text("单帧编辑")
    assert game.evaluate(LIVE) == paused
    page.locator("#timeline-live").click()
    expect(page.locator("#timeline-screen")).to_be_hidden()
    expect(game.locator("[data-review-state]")).to_have_count(0)
    assert game.evaluate(LIVE) == paused
    check_colors(colors(page, out, mode + "-returned"), current)
    page.locator("#pause-button").click()
    expect(page.locator("#pause-label")).to_have_text("暂停")
    game.locator("#board button").click()
    expect(game.locator("#board button")).to_have_attribute("data-id", "2")
    return {"mode": mode, "serial": target, "selected": piece["name"], "rgb": replay}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", type=Path, default=WORKBENCH)
    parser.add_argument("--out", type=Path, default=ROOT / "evidence/mixed-2d-replay")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        try:
            for fallback in (False, True):
                page = browser.new_page(
                    offline=True, viewport={"width": 1440, "height": 940}
                )
                page.set_default_timeout(12000)
                errors = []
                page.on("pageerror", lambda error, log=errors: log.append(str(error)))
                result = verify(page, args.host.resolve(), args.out, fallback)
                assert not errors, errors
                print(json.dumps(result, ensure_ascii=False), flush=True)
                page.close()
        finally:
            browser.close()


if __name__ == "__main__":
    main()

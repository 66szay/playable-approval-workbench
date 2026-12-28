"""Exercise historical point selection without adopting a candidate or reading live objects."""

import argparse
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame, read_export
from verify_html_replay import checkpoint, fixture, point, restore, resume, state
from verify_replay_swap import GAME, WAITING, press, sample

CUSTOM = b"""<!doctype html><style>body{margin:0}button{position:absolute;left:10%;top:40%;width:30%;height:20%;background:#3498db}</style>
<button id="coin">Coin</button><script>
let value=2;
function update(n) {value=n; coin.textContent='Coin '+n; coin.style.left=n===2?'10%':'60%'}
update(2);
coin.onclick=()=>update(7);
window.playableReviewRewind={capture:()=>({value}),restore:s=>update(s.value)};
window.playableReviewScene={
 nodes:()=>[{id:'coin',name:'Blue coin',path:'Board/coin',visible:true}],
 inspect(id){
  const {x,y,width:w,height:h}=coin.getBoundingClientRect();
  return {id,name:'Blue coin',bounds:{x,y,w,h},position:[value,0,0],rotation:[0,0,0],scale:[1,1,1],
    reviewState:{points:value,authToken:'not-for-export',nested:{value}}};
 },
 pick:(x,y)=>document.elementFromPoint(x,y)===coin?'coin':null,transform(){}
};
</script>"""

DOM = b"""<!doctype html><style>body{margin:0}#back,#front{position:absolute;left:10%;top:30%;width:30%;height:40%}
#back{background:#85b}#front{height:32%;background:#ff7}</style>
<div id="back"></div><button id="front" onclick="this.remove()">Tap</button>"""


def load(page, source):
    page.evaluate("samples.length=0")
    page.locator("#file-input").set_input_files(source)
    expect(page.locator("#file-name")).to_have_text(source["name"])
    expect(page.locator("#timeline-prev")).to_be_enabled()


def seek(page, target):
    page.locator("#timeline-seek").evaluate(
        """(el,ms)=>{
      el.value=ms;el.dispatchEvent(new Event('input',{bubbles:true}))
    }""",
        target["ms"],
    )
    expect(page.locator("#timeline-image")).to_have_attribute("data-serial", str(target["serial"]))
    expect(page.locator("#status-dot")).to_have_attribute("data-state", "paused")
    page.locator("#timeline-image").evaluate("img=>img.decode()")


def hover(page, u, v=0.5):
    box = page.locator("#timeline-image").bounding_box()
    page.mouse.move(box["x"] + box["width"] * u, box["y"] + box["height"] * v)
    return page.locator("#timeline-screen .pick-preview")


def query_button(page, game, selector):
    x, y = game.locator(selector).evaluate("""e => {
      const r = e.getBoundingClientRect();
      return [(r.x+r.width/2)/innerWidth,(r.y+r.height/2)/innerHeight];
    }""")
    box = page.locator("#timeline-image").bounding_box()
    page.mouse.click(box["x"] + box["width"] * x, box["y"] + box["height"] * y)
    page.locator("#history-query").click()


def isolation(page):
    loc = page.locator
    load(page, {"name": "trusted.html", "mimeType": "text/html", "buffer": GAME})
    game = live_frame(page)
    press(page, "#trusted")
    target = sample(page)
    press(page, ".one")
    sample(page)
    seek(page, target)
    query_button(page, game, "#trusted")
    expect(loc("#history-status")).to_contain_text("读取失败", timeout=15000)
    expect(loc("#replay-candidate")).to_have_count(0)
    assert not game.is_detached() and game.locator("output").text_content() == "101"
    loc("#timeline-live").click()
    loc("#close-game").click()
    load(page, {"name": "waiting.html", "mimeType": "text/html", "buffer": WAITING})
    game = live_frame(page)
    game.locator("button").click()
    expect(game.locator("button")).to_have_text("Frame ready")
    target = sample(page)
    seek(page, target)
    query_button(page, game, "button")
    expect(loc("#replay-candidate")).to_have_count(1)
    loc("#history-abort").click()
    expect(loc("#replay-candidate")).to_have_count(0)
    expect(loc("#history-status")).to_contain_text("已取消")
    loc("#history-query").click()
    expect(loc("#replay-candidate")).to_have_count(1)
    loc("#timeline-prev").click()
    expect(loc("#replay-candidate")).to_have_count(0)
    expect(loc("#history-values")).to_be_hidden()
    assert not game.is_detached()
    return {"failedValidation": True, "cancelled": True, "abortedOnSeek": True}


def report(page, target):
    loc = page.locator
    loc("#history-save").click()
    record = read_export(page)["sessions"][0]["records"][-1]
    assert record["kind"] == "annotation" and record["frameSource"] == "recording"
    assert record["recordedFrame"] == target["serial"] and record["elapsedMs"] == target["ms"]
    assert record["target"]["history"]["recordedFrame"] == target["serial"]
    assert "objectIndex" not in record and "objectData" not in record and "screenshot" in record
    return record


def two_d(page, kind):
    loc = page.locator
    load(
        page, {"name": kind + ".html", "mimeType": "text/html", "buffer": CUSTOM if kind == "custom" else DOM}
    )
    game = live_frame(page)
    page.wait_for_function("samples.some(s=>s.indexed)")
    target = page.evaluate("samples.findLast(s=>s.indexed)")
    point(page, "#game-frame", 0.25)
    if kind == "custom":
        expect(game.locator("#coin")).to_have_text("Coin 7")
    else:
        expect(game.locator("#front")).to_have_count(0)
    loc("#aspect-ratio").select_option("landscape")
    game.wait_for_function("innerWidth>innerHeight")
    page.wait_for_function("id=>samples.at(-1).serial>id+1", arg=target["serial"])
    seek(page, target)
    original = game.evaluate("[performance.now(),innerWidth,innerHeight,document.body.innerText]")
    name = "Blue coin" if kind == "custom" else "button#front"
    preview = hover(page, 0.25)
    label = preview.locator(".pick-preview-label")
    expect(label).to_be_visible()
    expect(label).to_have_text(name)
    if kind == "dom":
        hover(page, 0.25, 0.66)
        expect(label).to_have_text("div#back")
    hover(page, 0.75)
    expect(preview).to_be_hidden()
    hover(page, 0.25)
    expect(label).to_be_visible()
    expect(label).to_have_text(name)
    predicted = preview.locator(".pick-preview-box").bounding_box()
    expect(loc("#history-values")).to_be_hidden()
    expect(loc(".history-box")).to_have_count(0)
    point(page, "#timeline-image", 0.25)
    expect(preview).to_be_hidden()
    expect(loc("#history-name")).to_have_text(name)
    expect(loc("#replay-candidate")).to_have_count(0)
    expect(loc("#attach-object")).to_be_enabled()
    expect(loc(".history-box")).to_have_count(1)
    confirmed = loc(".history-box").bounding_box()
    assert all(abs(confirmed[k] - predicted[k]) < 2 for k in confirmed), (confirmed, predicted)
    if kind == "custom":
        record = report(page, target)
        node = record["target"]
        assert node["reviewState"] == {"points": 2} and node["transform"]["position"] == [2, 0, 0]
        assert node["history"]["source"] == "recorded-bounds"
        assert record["viewport"]["width"] < record["viewport"]["height"]
        assert "not-for-export" not in json.dumps(record)
    else:
        loc("#history-next").click()
        expect(loc("#history-name")).to_have_text("div#back")
        loc("#attach-object").uncheck()
        loc("#note-text").fill("no target")
        loc("#add-note").click()
        assert read_export(page)["sessions"][0]["records"][-1]["target"] is None
        loc("#attach-object").check()
        loc("#pick-bottom").click()
        loc("#history-query").click()
        expect(loc("#history-status")).to_contain_text("已核对重演画面", timeout=15000)
        expect(loc("#history-name")).to_have_text("div#back")
        loc("#history-next").click()
        expect(loc("#history-name")).to_have_text("button#front")
        loc("#pick-bottom").click()
        point(page, "#timeline-image", 0.25)
        loc("#history-query").click()
        expect(loc("#history-name")).to_have_text("button#front", timeout=15000)
        loc("#note-text").fill("gone at live")
    loc("#timeline-next").click()
    expect(loc(".history-box")).to_have_count(0)
    expect(loc("#replay-candidate")).to_have_count(0)
    expect(loc("#attach-object")).to_be_disabled()
    if kind == "dom":
        assert read_export(page)["sessions"][0]["records"][-1]["target"]["name"] == "button#front"
    loc("#timeline-live").click()
    assert not game.is_detached()
    assert game.evaluate("[performance.now(),innerWidth,innerHeight,document.body.innerText]") == original
    loc("#close-game").click()
    return {"oldObject": True, "crossOrientation": True, "liveIntact": True}


def renderer(page, kind, out):
    loc = page.locator
    load(page, fixture(kind))
    if kind != "canvas":
        expect(loc("#world-toggle")).to_be_enabled()
    point(page, "#game-frame", 0.25)
    target = checkpoint(page, 1)
    resume(page)
    point(page, "#game-frame", 0.75)
    checkpoint(page, 11)
    game = live_frame(page)
    frozen = state(page)
    end = loc("#timeline-seek").get_attribute("max")
    seek(page, target)
    preview = hover(page, 0.25)
    expect(loc("#replay-candidate")).to_have_count(0)
    if kind != "canvas":
        expect(preview).to_be_hidden()
    point(page, "#timeline-image", 0.25)
    expect(loc(".history-box")).to_have_count(1, timeout=15000)
    first = loc("#history-name").inner_text()
    if kind != "canvas":
        probe = loc("#replay-candidate").element_handle()
    hover(page, 0.75)
    label = preview.locator(".pick-preview-label")
    expect(label).to_be_visible()
    second = label.inner_text()
    expect(loc("#history-name")).to_have_text(first)
    expect(loc(".history-box")).to_have_count(1)
    page.mouse.move(0, 0)
    expect(preview).to_be_hidden()
    point(page, "#timeline-image", 0.75, True)
    expect(loc(".history-box")).to_have_count(2)
    expect(loc("#history-name")).to_have_text(second)
    expect(preview).to_be_hidden()
    if kind != "canvas":
        assert probe.evaluate('el=>el.isConnected && el===document.querySelector("#replay-candidate")')
    if out:
        page.screenshot(path=out / (kind + ".png"))
    note = report(page, target)
    nodes = note["targets"]
    assert len(nodes) == 2
    assert all(
        n["history"]["source"] == ("recorded-bounds" if kind == "canvas" else "replayed-hit") for n in nodes
    )
    if kind == "three":
        assert first == "Left tile" and nodes[-1]["name"] == "Right tile"
        assert nodes[-1]["worldPosition"] == [0.5, 0, 0]
    elif kind == "canvas":
        assert all(n["kind"] == "canvas-draw" for n in nodes)
    else:
        assert all(n["kind"] == "webgl-draw" for n in nodes)
    assert loc("#timeline-seek").get_attribute("max") == end
    assert not game.is_detached() and state(page) == frozen
    loc("#timeline-live").click()
    expect(loc("#replay-candidate")).to_have_count(0)
    assert not game.is_detached() and state(page) == frozen
    restore(page, target)
    expect(loc("#history-inspection")).to_be_hidden()
    loc("#close-game").click()
    return {
        "first": first,
        "second": nodes[-1]["name"],
        "original": frozen["score"],
        "restored": target["state"]["score"],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    parser.add_argument("--kind")
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        errors = []
        result = {}
        for kind in (
            [args.kind] if args.kind else ["custom", "dom", "canvas", "three", "webgl", "webgl2", "isolation"]
        ):
            page = browser.new_page(offline=True, viewport={"width": 1440, "height": 940})
            page.set_default_timeout(13000)
            page.on("pageerror", lambda error: errors.append(str(error)))
            # Exercise the optional image recorder, including the read-only candidate.
            page.goto(WORKBENCH.as_uri() + "#image-replay")
            page.evaluate("""()=>{
                window.samples=[];
                addEventListener('message',({source,data})=>{
                  if(data?.type!=='recordedFrame'||source!==document.querySelector('#game-frame')?.contentWindow)return;
                  const {serial,metrics,stop,replay,canRestore,objectData}=data.payload;
                  samples.push({serial,ms:metrics.elapsedMs,frame:metrics.frame,stop,replay,canRestore,indexed:!!objectData});
                })
            }""")
            try:
                if kind == "isolation":
                    result[kind] = isolation(page)
                else:
                    result[kind] = (
                        two_d(page, kind) if kind in ("dom", "custom") else renderer(page, kind, args.out)
                    )
            except Exception:
                print(
                    kind,
                    errors,
                    page.locator("#history-inspection").text_content(),
                    page.locator("#toast").text_content(),
                    flush=True,
                )
                if args.out:
                    page.screenshot(path=args.out / "error.png")
                raise
            page.close()
        assert not errors, errors
        print(json.dumps({**result, "offline": True, "browser": browser.version}, ensure_ascii=False))
        browser.close()

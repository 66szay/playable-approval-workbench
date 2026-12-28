"""Scrub and play local SVG/DOM and Cocos RV states without launching a second game."""

import argparse
import hashlib
import io
import json
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, annotation_image, live_frame, read_export
from verify_cocos_replay import RV, contacts_at, walk

SVG_DOM = b"""<!doctype html><style>
html,body{margin:0;height:100%;background:#152438}
svg{position:absolute;width:36%;height:30%;left:32%;top:8%}
button{position:absolute;left:25%;width:50%;top:52%;height:20%;border:0;background:#efa636}
#new{background:#24b099}
</style>
<svg id="medal" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
  <circle id="rim" cx="50" cy="50" r="47" fill="#31bcdc"/>
  <path id="badge" d="M50 12 L60 36 88 40 66 58 74 85 50 71 26 85 34 58 12 40 40 36Z"
    fill="#ffc94f" stroke="#fefaf2" stroke-width="3"/>
</svg>
<button id="old">Earlier object</button>
<script>
window.steps=0;
function next(){ ++steps; requestAnimationFrame(next); }
next();
document.querySelector('#old').onclick=e=>{
  const b=document.createElement('button');b.id='new';b.textContent='Later object';e.target.replaceWith(b);
};
</script>"""

# Observe old attribute values too. A transient wait or a short-lived candidate
# must fail the test even if it is gone by the next Python round trip.
MONITOR = """() => {
  const screen=document.querySelector('#timeline-screen'), slider=document.querySelector('#timeline-seek');
  const log=window.scrub={samples:[],rendered:[],signals:[],waits:[],candidates:0,inputs:0,blobs:0};
  slider.addEventListener('input',()=>log.inputs++);
  addEventListener('message',({source,data})=>{
    if(data?.channel!=='playable-review-v1')return;
    if(['replayPlan','replayProgress','replayTraceRequest','rewindReady','rewindFailed'].includes(data.type))
      log.signals.push(data.type);
    if(source!==document.querySelector('#game-frame')?.contentWindow || data.type!=='recordedFrame')return;
    const {serial,metrics,stop,localState,stateOnly,blob}=data.payload;
    if(!stateOnly || blob)log.blobs++;
    log.samples.push({serial,ms:metrics.elapsedMs,frame:metrics.frame,stop,method:localState||null});
  },true);
  const check=text=>{
    if(/正在(?:独立)?重演|重演中|兼容重演/.test(text||''))log.waits.push(text);
  };
  new MutationObserver(records=>{
    for(const r of records)for(const el of r.addedNodes)
      if(el.id==='replay-candidate')log.candidates++;
  }).observe(document.body,{subtree:true,childList:true});
  new MutationObserver(records=>{
    for(const r of records){
      const now=screen.getAttribute(r.attributeName);
      if(r.attributeName==='data-rendered' && now)log.rendered.push(+now);
      if(r.attributeName==='data-wait'){check(now);check(r.oldValue)}
      if(r.attributeName==='data-method' && [now,r.oldValue].includes('replay'))log.signals.push('method');
    }
  }).observe(screen,{attributes:true,attributeOldValue:true,
                     attributeFilter:['data-wait','data-method','data-rendered']});
  const observer=new MutationObserver(rows=>{
    for(const row of rows){
      for(const node of row.addedNodes)check(node.textContent);
      if(row.type==='characterData'){check(row.target.data);check(row.oldValue)}
    }
  });
  for(const id of ['timeline-frame','timeline-restore-status','history-status','toast']){
    const el=document.getElementById(id);
    if(el)observer.observe(el,{childList:true,subtree:true,characterData:true,characterDataOldValue:true});
  }
  window.seekTime=ms=>{slider.value=ms;slider.dispatchEvent(new Event('input',{bubbles:true}))};
  window.visibleSample=()=>{
    const sample=log.samples.find(s=>s.serial===+screen.dataset.rendered);
    return sample && sample.ms===+slider.value ? sample : null;
  };
}"""


def pause(page, method):
    count = page.evaluate("scrub.samples.length")
    page.wait_for_function(
        "([n,m])=>scrub.samples.slice(n).filter(s=>s.method===m).length>=6",
        arg=[count, method],
    )
    page.locator("#pause-button").click()
    page.wait_for_function("n=>scrub.samples.length>n && scrub.samples.at(-1).stop", arg=count)
    if method == "cocos":
        expect(page.locator("#world-overlay")).to_be_visible()
        page.locator("#world-toggle").click()
        expect(page.locator("#world-overlay")).to_be_hidden()
    sample = page.evaluate("scrub.samples.at(-1)")
    assert sample["method"] == method, sample
    return sample


def snapshot(frame, cocos):
    if cocos:
        return {
            "clock": frame.evaluate(
                "[performance.now(),cc.director.getTotalFrames(),cc.director.isPaused()]"
            ),
            "state": frame.evaluate(RV),
        }
    return frame.evaluate("""() => ({clock:[performance.now(),steps],button:document.querySelector('button').id,
       svg:document.querySelector('svg').outerHTML})""")


def assert_local(page):
    info = page.evaluate("""()=>({candidates:scrub.candidates,signals:scrub.signals,
        waits:scrub.waits,blobs:scrub.blobs,extraFrame:!!document.querySelector('#replay-candidate')})""")
    assert not any(info.values()), info
    return info


def wait_displayed(page, ms):
    page.wait_for_function("ms=>visibleSample()?.ms===ms", arg=ms, timeout=15000)
    sample = page.evaluate("visibleSample()")
    assert (
        sample["method"]
        and page.locator("#timeline-screen").get_attribute("data-method") == sample["method"]
    ), sample
    return sample


def check_thumbnail(canvas, serial, kind, output):
    expect(canvas).to_be_visible()
    expect(canvas).to_have_attribute("data-serial", serial)
    expect(canvas).to_have_attribute("data-kind", kind)
    # External browser screenshot only. This never reads or draws the playable's canvas.
    png = canvas.screenshot()
    if output:
        output.write_bytes(png)
    with Image.open(io.BytesIO(png)) as bitmap:
        colors = bitmap.convert("RGB").getcolors(maxcolors=bitmap.width * bitmap.height)
        assert len(colors) > 4 and max(n for n, _ in colors) < bitmap.width * bitmap.height * 0.995
        return {"serial": int(serial), "kind": kind, "size": bitmap.size, "colors": len(colors)}


def scrub_timeline(page, name, out):
    seek = page.locator("#timeline-seek")
    first, last = seek.evaluate("s=>[+s.min,+s.max]")
    assert last > first
    box = seek.bounding_box()
    left, right, y = box["x"] + 2, box["x"] + box["width"] - 2, box["y"] + box["height"] / 2
    hovered = []
    kind = "录制画面" if name == "cocos" else "状态预览"
    card = page.locator("#timeline-keys .tl-key").last
    mini = check_thumbnail(
        card.locator("canvas"),
        card.get_attribute("data-serial"),
        kind,
        out / (name + "-card.png") if out else None,
    )
    for at in (left, (left + right) / 2, right):
        page.mouse.move(at, y, steps=4)
        hint = page.locator("#timeline-hint")
        expect(hint).to_be_visible()
        hovered.append(
            check_thumbnail(
                hint.locator("canvas"),
                hint.get_attribute("data-serial"),
                kind,
                out / (name + "-hover-" + str(len(hovered)) + ".png") if out else None,
            )
        )
    assert len({item["serial"] for item in hovered}) >= 2, hovered
    assert_local(page)
    # Use real mouse drags and a burst of time changes in one task. The
    # endpoints exercise the loading prefix and the final pause, respectively.
    endpoints = []
    for start, end, ms in [(right, left, first), (left, right, last)] * 2:
        page.mouse.move(start, y)
        page.mouse.down()
        page.mouse.move(end, y, steps=14)
        page.mouse.up()
        endpoints.append(wait_displayed(page, ms)["serial"])
    page.evaluate(
        """([first,last])=>{
        for(let pass=0;pass<4;pass++)for(let k=0;k<=32;k++)
          seekTime(first+Math.round((last-first)*(pass%2?32-k:k)/32))
    }""",
        [first, last],
    )
    start = wait_displayed(page, first)
    assert_local(page)
    page.locator("#timeline-rate").select_option("8")
    before = page.evaluate("scrub.rendered.length")
    page.locator("#timeline-play").click()
    page.wait_for_function(
        """ms=>visibleSample()?.ms===ms &&
        document.querySelector('#timeline-play').getAttribute('aria-label')==='回放'""",
        arg=last,
        timeout=30000,
    )
    played = page.evaluate("n=>scrub.rendered.slice(n)", before)
    assert played and played[-1] == endpoints[-1], (played, endpoints)
    assert_local(page)
    return {
        "rangeMs": [first, last],
        "card": mini,
        "hovered": hovered,
        "endpoints": endpoints,
        "first": start,
        "played": played,
        "inputEvents": page.evaluate("scrub.inputs"),
    }


def verify(page, args, cocos):
    name = "cocos" if cocos else "svg-dom"
    errors = []
    loc = page.locator
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(15000)
    page.goto(args.html.resolve().as_uri())
    page.evaluate(MONITOR)
    source = (
        args.game.resolve()
        if cocos
        else {"name": "svg-dom.html", "mimeType": "text/html", "buffer": SVG_DOM}
    )
    loc("#file-input").set_input_files(source)
    expect(loc("#timeline-play")).to_be_enabled(timeout=60000)
    if cocos:
        expect(loc("#adapter-label")).to_have_text("cocos", timeout=60000)
    frame = live_frame(page)
    if cocos:
        frame.wait_for_function(
            "cc.director.getScene().getComponentInChildren('RepairTripFlow')?.screen==='camp'"
        )
        walk(page, 1, False)
    method = "cocos" if cocos else "2d"
    anchor = pause(page, method)
    if cocos:
        contact = contacts_at(frame)[0]
        position = frame.evaluate(RV)["position"]
    else:
        contact = {"x": 0.5, "y": 0.62, "name": "button#old"}
    loc("#pause-button").click()
    expect(loc("#pause-label")).to_have_text("暂停")
    if cocos:
        frame.wait_for_function("!cc.director.isPaused()", polling=30)
        walk(page, -1, False)
    else:
        frame.locator("#old").click()
        expect(frame.locator("#new")).to_be_visible()
    pause(page, method)
    frozen = snapshot(frame, cocos)
    if cocos:
        assert frozen["state"]["position"] != position
    attachments = []
    page.on("frameattached", lambda f: attachments.append(f.name))
    result = scrub_timeline(page, name, args.out)
    page.evaluate("ms=>seekTime(ms)", anchor["ms"])
    shown = wait_displayed(page, anchor["ms"])
    if cocos:
        assert frame.evaluate(RV)["position"] == position
    rect = loc("#timeline-image").bounding_box()
    x, y = rect["x"] + contact["x"] * rect["width"], rect["y"] + contact["y"] * rect["height"]
    page.mouse.move(x, y)
    page.mouse.click(x, y)
    expect(loc("#history-name")).to_have_text(contact["name"])
    expect(loc("#tree-heading")).to_have_text("对象层级 · 历史")
    selected = loc("#tree-list .tree-item[aria-pressed=true]")
    expect(selected).to_have_count(1)
    expect(selected).to_contain_text(contact["name"])
    if cocos:
        expect(selected).to_have_attribute("data-node-id", contact["id"])
    else:
        expect(loc("#tree-list")).not_to_contain_text("button#new")
        expect(loc("#tree-list")).to_contain_text("svg#medal")
    if args.out:
        page.screenshot(path=args.out / (name + "-history.png"))
    loc("#history-save").click()
    actual = page.evaluate("visibleSample()")
    assert actual == shown
    notes = [r for r in read_export(page)["sessions"][0]["records"] if r["kind"] == "annotation"]
    note = notes[-1]
    assert note["recordedFrame"] == actual["serial"] == note["target"]["history"]["recordedFrame"]
    assert note["elapsedMs"] == actual["ms"] and note["frame"] == actual["frame"]
    assert note["target"]["name"] == contact["name"]
    image = annotation_image(note)
    if not cocos:
        r, g, b = image.getpixel((int(image.width * .31), int(image.height * .57)))
        assert r > 215 and 130 < g < 195 and b < 90  # old amber button, never its teal replacement
    assert str(note["target"]["id"]) == selected.get_attribute("data-node-id")
    loc("#timeline-live").click()
    expect(loc("#history-inspection")).to_be_hidden()
    expect(loc("#tree-heading")).to_have_text("对象层级")
    # Allow queued stateView.leave and any deferred replay timer to run.
    page.wait_for_timeout(250)
    assert frame == live_frame(page) and not frame.is_detached()
    after = snapshot(frame, cocos)
    assert after == frozen, (after, frozen)
    assert not attachments and not errors, (attachments, errors)
    return {
        **result,
        **assert_local(page),
        "anchor": anchor,
        "annotationFrame": actual,
        "target": note["target"]["name"],
        "frozenClock": frozen["clock"],
        "liveRestored": True,
        "addedFrames": attachments,
        "pageErrors": errors,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--html", type=Path, default=WORKBENCH)
    parser.add_argument("--game", type=Path, help="Also run against the Cocos daytime RV package")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    report = {"htmlSha256": hashlib.sha256(args.html.read_bytes()).hexdigest(), "offline": True}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        try:
            for cocos in [False, True] if args.game else [False]:
                page = browser.new_page(offline=True, viewport={"width": 1500, "height": 980})
                try:
                    report[args.game.name if cocos else "svg-dom"] = verify(page, args, cocos)
                finally:
                    page.close()
        finally:
            browser.close()
    assert report["htmlSha256"] == hashlib.sha256(args.html.read_bytes()).hexdigest(), (
        "Build changed during test"
    )
    if args.out:
        (args.out / "verification.json").write_text(
            json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
    print(json.dumps(report))

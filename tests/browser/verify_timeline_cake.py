"""Offline Easy8 AppLovin regression. Review a cake that disappeared after the opening merge."""

import argparse
import base64
import hashlib
import io
import json
import statistics
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame, read_export

MONITOR = """() => {
  const screen = document.querySelector('#timeline-screen');
  const slider = document.querySelector('#timeline-seek');
  const log = window.cakeTrace = {points:[], replay:[], seeks:[]};
  addEventListener('message', ({data,source})=>{
    if (data?.channel!=='playable-review-v1') return;
    if (/^(replayPlan|replayProgress|rewindReady|rewindFailed)$/.test(data.type)) log.replay.push(data.type);
    if (source!==document.querySelector('#game-frame')?.contentWindow || data.type!=='recordedFrame') return;
    const {serial,stop,metrics,localState}=data.payload;
    if (localState==='cocos') log.points.push({serial,ms:metrics.elapsedMs,frame:metrics.frame,stop});
  });
  window.cakeSeek = async point=>{
    const started=performance.now();
    const status = await new Promise((resolve,reject)=>{
      const obs = new MutationObserver(()=>{
        if (+screen.dataset.rendered===point.serial) {
          obs.disconnect();
          clearTimeout(timer);
          resolve({...screen.dataset,ackMs:performance.now()-started});
        }
      });
      const timer = setTimeout(()=>{
        obs.disconnect();
        reject(Error(JSON.stringify({wanted:point,displayed:screen.dataset})));
      },4000);
      obs.observe(screen,{attributes:true});
      slider.value=point.ms;
      slider.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    log.seeks.push({...point,...status,afterTwoRAFMs:performance.now()-started});
  };
}"""

CLOCK = "()=>[performance.now(),cc.director.getTotalFrames(),cc.director.isPaused()]"
SNAPSHOT = "()=>window.__cakeCounter.snapshot()"
# Before merging, establish the identity of a strawberry slice at the test coordinates.
# Its parent becomes inactive once the completed cake is removed from the board.
OLD_SLICE = """() => {
  const p=window.__cakeCounter.snapshot().boardPoints[5];
  for (const [dx,dy] of [[10,0],[13,3],[-8,8],[6,-10],[3,6]]) {
    const x=Math.round(p.x+dx), y=Math.round(p.y+dy);
    const id=window.reviewCocos.pick(x,y);
    const n=id && window.reviewCocos.inspect(id);
    if (n?.name==='PinkCreamSlice' && n.path.includes('/Board plate 6/'))
      return {id,name:n.name,path:n.path,x,y};
  }
}"""

# Match the review clock's Cocos END_FRAME counter. A transient slice leaves
# its plate, travels under the moving parent, then returns to a pool. An
# arbitrary fraction of total run time can easily miss this failure window.
TRACK_MOTION = """start=>{
  const frames=window.cakeMotion={frame:start,byFrame:{}};
  const event=cc.Director.EVENT_END_FRAME || cc.Director.EVENT_AFTER_DRAW;
  cc.director.on(event,()=>{
    if(cc.director.isPaused())return;
    frames.frame++;
    for(const model of cc.director.getScene().renderScene.models) {
      const n=model.node;
      if(n?.name!=='PinkCreamSlice' || !n.activeInHierarchy ||
         n.parent?.name!=='Moving plates and slices')continue;
      const names=[];
      for(let item=n;item;item=item.parent)names.unshift(item.name);
      const camera=cc.director.getScene().getComponentsInChildren('cc.Camera')
          .find(c=>c.enabledInHierarchy && (c.visibility & n.layer));
      const pt=camera.worldToScreen(model.worldBounds.center);
      const x=Math.round(pt.x*innerWidth/camera.camera.width);
      const y=Math.round(innerHeight*(1-pt.y/camera.camera.height));
      if(window.reviewCocos.pick(x,y)===n.uuid){
        frames.byFrame[frames.frame]={id:n.uuid,path:names.join('/'),x,y};
        break;
      }
    }
  });
}"""


def pause(page):
    total = page.evaluate("cakeTrace.points.length")
    page.locator("#pause-button").click()
    page.wait_for_function(
        "n=>cakeTrace.points.length>n && cakeTrace.points.at(-1).stop", arg=total
    )
    expect(page.locator("#world-overlay")).to_be_visible()
    page.locator("#world-toggle").click()
    expect(page.locator("#world-overlay")).to_be_hidden()
    return page.evaluate("cakeTrace.points.find(p=>p.ms===cakeTrace.points.at(-1).ms)")


def rgb(png):
    return Image.open(io.BytesIO(png)).convert("RGB")


def mean_delta(a, b, area=None):
    diff = ImageChops.difference(a, b.resize(a.size))
    return round(
        statistics.mean(ImageStat.Stat(diff.crop(area) if area else diff).mean), 3
    )


def preview(holder, ref, out):
    expect(holder).to_be_visible()
    serial = holder.get_attribute("data-serial")
    visual = holder.locator("canvas:visible, img:visible").first
    expect(visual).to_be_visible()
    if visual.evaluate("el=>el.tagName==='CANVAS'"):
        expect(visual).to_have_attribute("data-serial", serial)
        kind = visual.get_attribute("data-kind")
        # The 36px card includes rounded CSS corners, so compare the thumbnail
        # itself rather than background pixels from its enclosing button.
        data = visual.evaluate("el=>el.toDataURL().split(',')[1]")
        small = rgb(base64.b64decode(data))
        visual.screenshot(path=out)
    else:
        visual.evaluate("el=>el.decode()")
        kind = "img"
        small = rgb(visual.screenshot(path=out))
    return {"serial": int(serial), "kind": kind, "rgbMeanError": mean_delta(small, ref)}


def pending_proposal(page, out, report, point, target, reference):
    # Verify only a pending suggestion. This channel package has no workbench
    # manifest and the regression does not sign off on the imported original.
    loc = page.locator
    loc("#history-propose").click()
    loc("#history-edit-note").fill("离线回归测试，核对合成动画中切片的历史位置。")
    loc("#history-edit-save").click()
    expect(loc("#history-edit-dialog")).to_be_hidden()
    loc("[data-work=packages]").click()
    loc("#pkg-check").click()
    expect(loc("#pkg-history-proposals")).to_be_visible()
    expect(loc("#pkg-replay-picture")).to_be_visible()
    loc("#pkg-include-replay").check()
    loc("#pkg-approval").screenshot(path=out / "pending.png")
    with page.expect_download() as dl:
        loc("#pkg-history-export").click()
    pending = json.loads(Path(dl.value.path()).read_text(encoding="utf-8-sig"))
    assert pending["html_sha256"] == report["gameSha256"] and "decision" not in pending
    (item,) = pending["history_proposals"]
    assert item["status"] == "pending" and item["recordedFrame"] == point["serial"]
    assert (
        item["targets"][0]["id"] == target["id"]
        and item["targets"][0]["path"] == target["path"]
    )
    shot = pending["preview_reference"]
    assert (
        shot["source"] == "preview-recording"
        and shot["recorded_frame"] == point["serial"]
    )
    delta = mean_delta(reference, rgb(base64.b64decode(shot["image"].split(",")[1])))
    report["proposal"] = {
        "status": item["status"],
        "selected": target["id"],
        "serial": item["recordedFrame"],
        "imageRgbError": delta,
    }
    assert delta < 12
    loc("[data-work=review]").click()


def verify(page, args, report):
    loc = page.locator
    out = args.out
    page.on("pageerror", lambda e: report["errors"].append(str(e)))
    page.goto(args.html.resolve().as_uri())
    page.evaluate(MONITOR)
    loc("#file-input").set_input_files(args.game.resolve())
    expect(loc("#adapter-label")).to_have_text("cocos", timeout=60000)
    frame = live_frame(page)
    frame.wait_for_function(
        """()=>{
        const s=window.__cakeCounter?.snapshot();
        return s?.target===8 && s.supplyInputReady && !s.conveyor.running && s.activeGuide?.to===9;
    }""",
        timeout=60000,
    )
    page.wait_for_function("cakeTrace.points.length>=24")
    report["engine"] = frame.evaluate("cc.ENGINE_VERSION")
    width, height = report["gameSize"] = frame.evaluate("[innerWidth,innerHeight]")
    opening = frame.evaluate(SNAPSHOT)
    assert opening["board"][5] == ["strawberry"] * 4 and not opening["board"][9]
    old = report["oldSlice"] = frame.evaluate(OLD_SLICE)
    assert old
    first = report["opening"] = pause(page)
    before = rgb(loc("#game-frame").screenshot(path=out / "before.png"))
    frame.evaluate(TRACK_MOTION, first["frame"])
    loc("#pause-button").click()
    frame.wait_for_function("!cc.director.isPaused()", polling=50)

    # Real mouse clicks at the exported game's own guide positions.
    def click(p, selector="#game-frame"):
        box = loc(selector).bounding_box()
        page.mouse.click(
            box["x"] + p["x"] / width * box["width"],
            box["y"] + p["y"] / height * box["height"],
        )

    click(opening["queueVisualPoints"][1])
    frame.wait_for_function("window.__cakeCounter.snapshot().selectedSupply===1")
    dropped = page.evaluate("cakeTrace.points.at(-1).serial")
    click(opening["boardPoints"][9])
    frame.wait_for_function("""()=>{
        const s=window.__cakeCounter.snapshot();
        return s.completedOrders===1 && s.phase==='ready' && s.placements===1 && !s.conveyor.running;
    }""")
    page.wait_for_function("n=>cakeTrace.points.at(-1).serial>n+20", arg=dropped)
    last = report["merged"] = pause(page)
    live = frame.evaluate(SNAPSHOT)
    assert live["board"][5] == [] and live["completed"]["strawberry"] == 1
    report["orders"] = [opening["completedOrders"], live["completedOrders"]]
    after = rgb(loc("#game-frame").screenshot(path=out / "merged.png"))
    clock = report["frozenClock"] = frame.evaluate(CLOCK)
    assert clock[-1] is True
    page.on("frameattached", lambda f: report["addedFrames"].append(f.name))

    card = loc("#timeline-keys .tl-key").last
    report["card"] = preview(card, after, out / "key.png")
    slider = loc("#timeline-seek")
    limits = slider.evaluate("s=>[+s.min,+s.max]")
    bounds = slider.bounding_box()
    ratio = (first["ms"] - limits[0]) / (limits[1] - limits[0])
    page.mouse.move(
        bounds["x"] + 5.5 + ratio * (bounds["width"] - 11),
        bounds["y"] + bounds["height"] / 2,
    )
    report["hover"] = preview(loc("#timeline-hint"), before, out / "hover.png")
    page.screenshot(path=out / "hover-ui.png")
    page.mouse.move(30, 30)

    points = page.evaluate(
        """([a,b])=>cakeTrace.points.filter((p,i,all)=>
      p.serial>a && p.ms<b && p.ms!==all[i-1]?.ms)""",
        [dropped, last["ms"]],
    )
    assert len(points) >= 3
    motion = frame.evaluate("cakeMotion")
    assert motion["frame"] == last["frame"], (motion["frame"], last)
    moving = [p for p in points if str(p["frame"]) in motion["byFrame"]]
    assert moving, motion
    mid = moving[len(moving) // 2]
    target = motion["byFrame"][str(mid["frame"])]
    report["transfer"] = {**mid, **target}
    page.evaluate("p=>cakeSeek(p)", mid)
    reference = rgb(
        loc("#timeline-image").screenshot(path=out / "transfer-history.png")
    )
    click(target, "#timeline-image")
    expect(loc("#tree-list .tree-item[aria-pressed=true]")).to_have_attribute(
        "data-node-id", target["id"]
    )
    loc("#clear-selection").click()
    loc("#tree-search").fill("PinkCreamSlice")
    item = loc(f'#tree-list .tree-item[data-node-id="{target["id"]}"]')
    expect(item).to_have_attribute("title", target["path"])
    item.click()
    expect(loc("#history-path")).to_have_text(target["path"])
    page.screenshot(path=out / "transfer.png")
    pending_proposal(page, out, report, mid, target, reference)
    loc("#tree-search").fill("")
    # Measure the acknowledgment separately from the two post-draw RAF callbacks.
    for point in [first, mid, points[-1], last] * 3 + [first]:
        page.evaluate("p=>cakeSeek(p)", point)
    report["seeks"] = page.evaluate("cakeTrace.seeks")
    report["ackMedianMs"] = statistics.median(s["ackMs"] for s in report["seeks"])
    report["ackMaxMs"] = max(s["ackMs"] for s in report["seeks"])
    expect(loc("#timeline-image")).to_have_attribute(
        "data-serial", str(first["serial"])
    )
    history = rgb(loc("#timeline-image").screenshot(path=out / "opening-history.png"))
    center = opening["boardPoints"][5]
    x, y = center["x"], center["y"]
    area = tuple(round(v) for v in (x - 19, y - 18, x + 19, y + 17))
    report["sliceRgbErrors"] = {
        "historyVsOpening": mean_delta(before, history, area),
        "mergedVsOpening": mean_delta(before, after, area),
    }
    click(old, "#timeline-image")
    expect(loc("#history-name")).to_have_text(old["name"])
    expect(loc("#history-path")).to_have_text(old["path"])
    expect(loc("#tree-list .tree-item[aria-pressed=true]")).to_have_attribute(
        "data-node-id", old["id"]
    )
    page.screenshot(path=out / "selected.png")
    report["outlined"] = loc(f'.history-box[data-node-id="{old["id"]}"]').is_visible()
    loc("#history-save").click()
    records = read_export(page)["sessions"][0]["records"]
    note = next(r for r in reversed(records) if r["kind"] == "annotation")
    assert note["target"]["id"] == old["id"] and note["target"]["path"] == old["path"]
    assert note["recordedFrame"] == first["serial"] and note["elapsedMs"] == first["ms"]
    report["annotation"] = {
        "serial": note["recordedFrame"],
        "selected": note["target"]["id"],
    }
    loc("#timeline-live").click()
    expect(loc("#timeline-screen")).to_be_hidden()
    page.wait_for_timeout(200)
    assert frame == live_frame(page) and frame.evaluate(CLOCK) == clock
    assert frame.evaluate(SNAPSHOT) == live
    report["liveRestored"] = True
    report["replay"] = page.evaluate("cakeTrace.replay")
    assert (
        not report["addedFrames"] and not report["errors"] and not report["replay"]
    ), report
    assert report["sliceRgbErrors"]["mergedVsOpening"] > 15
    assert report["sliceRgbErrors"]["historyVsOpening"] < 12
    for p in [report["hover"], report["card"]]:
        assert p["kind"] in ("录制画面", "img") and p["rgbMeanError"] < 22, p
    assert all(
        s["method"] == "cocos" and s.get("picture") == "true" for s in report["seeks"]
    )
    assert report["outlined"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--html", type=Path, default=WORKBENCH)
    parser.add_argument(
        "--game",
        type=Path,
        required=True,
        help="Standalone Easy8 standard AppLovin HTML",
    )
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    report = {
        "htmlSha256": hashlib.sha256(args.html.read_bytes()).hexdigest(),
        "gameSha256": hashlib.sha256(args.game.read_bytes()).hexdigest(),
        "game": args.game.name,
        "offline": True,
        "addedFrames": [],
        "errors": [],
        "passed": False,
    }
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            channel="chrome", args=["--enable-unsafe-swiftshader"]
        )
        report["chrome"] = browser.version
        page = browser.new_page(offline=True, viewport={"width": 1500, "height": 980})
        try:
            verify(page, args, report)
            assert (
                report["htmlSha256"]
                == hashlib.sha256(args.html.read_bytes()).hexdigest()
            )
            report["passed"] = True
        finally:
            if not report["passed"] and not page.is_closed():
                report["observedScreen"] = page.locator("#timeline-screen").evaluate(
                    "s=>({...s.dataset})"
                )
                page.screenshot(path=args.out / "failed.png")
            (args.out / "verification.json").write_text(
                json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf8"
            )
            print(json.dumps({k: v for k, v in report.items() if k != "seeks"}))
            browser.close()

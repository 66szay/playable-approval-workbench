"""Measure actual state seek and pick latency in desktop Chrome, with no app frame readback."""

import argparse
import hashlib
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT, WORKBENCH, annotation_image, drag_axis, live_frame, read_export
from verify_html_replay import fixture, point, restore, resume, state
from verify_state_2d import MEASURE, OBSERVE, summary
from verify_world_camera import difference

PICK = """async points=>{
  const image=document.querySelector('#timeline-image');
  const box=image.getBoundingClientRect(), label=document.querySelector('#history-name');
  const values=[];
  for (const u of points){
    values.push(await new Promise((resolve,reject)=>{
      const started=performance.now();
      const timer=setTimeout(()=>reject(Error('no pick: '+document.querySelector('#history-status').textContent)),4000);
      const observer=new MutationObserver(()=>{
        observer.disconnect();
        const ackMs=performance.now()-started;
        requestAnimationFrame(()=>requestAnimationFrame(()=>{
          clearTimeout(timer);
          resolve({ackMs,twoRafMs:performance.now()-started,name:label.textContent});
        }));
      });
      observer.observe(label,{childList:true});
      image.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:box.x+box.width*u,clientY:box.y+box.height*.5}));
    }))
  }
  return values;
}"""


def test_scene(browser, kind, out):
    page = browser.new_page(viewport={"width": 1440, "height": 940}, offline=True)
    page.set_default_timeout(15000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    loc = page.locator
    page.goto(WORKBENCH.as_uri())
    page.evaluate(OBSERVE.replace("serial:p.serial,", "serial:p.serial,frame:p.metrics.frame,"))
    loc("#file-input").set_input_files(fixture(kind))
    expect(loc("#world-toggle")).to_be_enabled()

    def pause(amount):
        old = page.evaluate("samples.at(-1)?.serial||0")
        loc("#pause-button").click()
        page.wait_for_function("n=>samples.at(-1)?.serial>n && samples.at(-1).stop", arg=old)
        row = page.evaluate("samples.at(-1)")
        row["state"] = state(page)
        assert row["state"]["score"] == amount
        return row

    point(page, "#game-frame", 0.25)
    early = pause(1)
    main = loc("#game-frame").screenshot()
    resume(page)
    point(page, "#game-frame", 0.75)
    latest = pause(11)
    original = live_frame(page)
    later = loc("#game-frame").screenshot()
    first = page.evaluate(MEASURE, [early])[0]
    assert first["method"] == ("three" if kind == "three" else "webgl"), (kind, early, first)
    recovered = loc("#timeline-image").screenshot()
    delta = difference(main, recovered)
    future_delta = difference(later, recovered)
    assert delta < 2 and future_delta > delta, (kind, delta, future_delta)
    warm = page.evaluate(MEASURE, [latest, early] * 10)
    assert all(s["method"] == first["method"] for s in warm)
    readings = page.evaluate(PICK, [0.25, 0.75] * 10)
    assert len({r["name"] for r in readings}) == 2
    loc("#history-save").click()
    record = read_export(page)["sessions"][0]["records"][-1]
    assert record["target"]["history"]["source"] == "state-hit"
    image = annotation_image(record)
    r, g, b = image.getpixel((image.width // 4, image.height // 2))
    assert r > 195 and b < 95, (kind, r, g, b)  # historical red tile, not live blue or a wireframe
    assert record["recordedFrame"] == early["serial"]
    assert original == live_frame(page) and state(page) == latest["state"]
    assert loc("#replay-candidate").count() == 0
    assert not page.evaluate("samples.some(s=>s.hasBlob || !s.stateOnly)")
    # The same presentation kind covers both raw draws and Three.js meshes.
    # Historical editing must check for recorded local transform data.
    move = loc("button[data-tool=move]")
    selected = loc("#tree-list .primary-selection .tree-item")
    expect(selected).to_have_attribute("data-node-id", record["target"]["id"])
    eye = loc("#tree-list .primary-selection .tree-visibility")
    expect(loc("#transform-form")).to_be_hidden()
    expect(loc("#history-inspection :is(input, form)")).to_have_count(0)
    expect(eye).to_be_enabled()
    expect(move).to_be_enabled()
    move.click()
    expect(loc("#timeline-screen .rv-handle[data-tool=move]").first).to_be_visible()
    expect(loc("#history-fields")).to_contain_text("局部位置" if kind == "three" else "渲染位置")
    properties = loc("#history-fields").inner_text()
    # In this camera view the X and Z handles overlap.
    original_y = record["target"]["transform"]["position"][1]
    drag_axis(page, "move", "y", 0, -20)
    expect(loc("#history-fields")).to_have_text(properties, use_inner_text=True)
    change = read_export(page)["sessions"][0]["records"][-1]
    assert change["kind"] == "annotation" and change["historyAction"] == "transform"
    assert change["before"]["position"][1] == original_y
    assert change["after"]["position"][1] > original_y
    assert change["recordedFrame"] == early["serial"]
    if kind != "three":
        assert change["target"]["transformSpace"] == "render"
    loc("#pick-button").click()
    page.screenshot(path=out / (kind + ".png"))
    loc("#timeline-live").click()
    expect(loc("#timeline-screen")).to_be_hidden()
    assert difference(later, loc("#game-frame").screenshot()) < 2
    restore(page, early)
    assert not errors, errors
    page.close()
    return {
        "firstSeek": first,
        "warmSeek": summary(warm),
        "pick": summary(readings),
        "node": record["target"],
        "transformAnnotation": True,
        "meanAbsoluteError": delta,
        "futureDifference": future_delta,
        "errors": errors,
        "blobFrames": 0,
        "restored": True,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--kind", choices=["three", "webgl", "webgl2"])
    parser.add_argument("--out", type=Path, default=ROOT / "evidence/state-timeline/renderers")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        data = {
            "browser": browser.version,
            "sha256": hashlib.sha256(WORKBENCH.read_bytes()).hexdigest(),
            "results": {},
        }
        for kind in [args.kind] if args.kind else ["three", "webgl", "webgl2"]:
            result = test_scene(browser, kind, args.out)
            data["results"][kind] = result
            print(kind, result, flush=True)
        browser.close()
        (args.out / "verification.json").write_text(
            json.dumps(data, ensure_ascii=False, indent=2), encoding="utf8"
        )

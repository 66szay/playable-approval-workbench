"""Offline timeline state redraw and branching benchmark, both workbench editions."""

import argparse
import hashlib
import io
import json
import math
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT, WORKBENCH, live_frame
from verify_html_replay import fixture, point

DOM = b"""<!doctype html><style>
body {margin:0;background:#11171b;color:white}
button {position:absolute;left:12%;top:39%;width:25%;height:22%;border:0;border-radius:12px}
output {position:absolute;left:44%;top:12%;font: bold 32px sans-serif}
</style><button id="tile">Token</button><output id="score"></output>
<script>
let data={score:0,steps:0};
function draw(){
    document.querySelector('#tile').style.backgroundColor=data.score>9?'#d65b21':'#01b888';
    document.querySelector('#score').textContent=data.score;
    document.body.dataset.state=JSON.stringify(data);
}
addEventListener('pointerdown',e=>{data.score+=e.clientX<innerWidth/2?1:10;draw()});
window.playableReviewRewind={capture:()=>data,restore:s=>{data=s;draw()}};
function update(){data.steps++;draw();requestAnimationFrame(update)}
update();
</script>"""

# Check the actual inter-frame packets, not the test's own browser screenshots.
OBSERVE = """() => {
  window.samples = [];
  addEventListener('message', ({source, data}) => {
    if (source !== document.querySelector('#game-frame')?.contentWindow ||
        data?.type !== 'recordedFrame') return;
    const p=data.payload;
    samples.push({serial:p.serial, ms:p.metrics.elapsedMs, viewport:p.viewport,
      stop:p.stop, method:p.localState, canRestore:p.canRestore, replay:!!p.replay,
      stateOnly:p.stateOnly, hasBlob:('blob' in p), bytes:p.stateBytes});
  });
}"""

# All timestamps share the host page's clock. The second RAF is a proxy for
# a paint opportunity, not a claim about display scan-out or input hardware.
MEASURE = """async points => {
  const screen=document.querySelector('#timeline-screen');
  const slider=document.querySelector('#timeline-seek');
  const result=[];
  for (const {serial,ms} of points) {
    if (screen.dataset.rendered===String(serial)) throw Error('seek did not change target');
    result.push(await new Promise((resolve,reject)=>{
      const watch=new MutationObserver(()=>{
        if (screen.dataset.rendered!==String(serial)) return;
        const ack=performance.now()-start;
        const method=screen.dataset.method;
        watch.disconnect();
        requestAnimationFrame(()=>requestAnimationFrame(()=>{
          clearTimeout(timer);
          resolve({serial,ms,method,ackMs:ack,twoRafMs:performance.now()-start});
        }));
      });
      watch.observe(screen,{attributes:true,attributeFilter:['data-rendered']});
      const timer=setTimeout(()=>{
        watch.disconnect();
        reject(Error('failed to display '+serial+' '+JSON.stringify(screen.dataset)));
      },10000);
      slider.value=ms;
      const start=performance.now();
      slider.dispatchEvent(new Event('input',{bubbles:true}));
    }));
  }
  return result;
}"""


def summary(rows):
    def quantiles(key):
        values = sorted(row[key] for row in rows)
        return {
            f"p{q}": round(values[math.ceil(q * len(values) / 100) - 1], 2)
            for q in (50, 95, 100)
        }

    return {
        "n": len(rows),
        "ackMs": quantiles("ackMs"),
        "twoRafMs": quantiles("twoRafMs"),
    }


def state(page):
    return live_frame(page).evaluate(
        "JSON.parse(document.querySelector('[data-state]').dataset.state)"
    )


def pause(page, expected):
    live_frame(page).wait_for_function(
        "n=>JSON.parse(document.querySelector('[data-state]').dataset.state).score===n",
        arg=expected,
    )
    prior = page.evaluate("samples.at(-1)?.serial || 0")
    page.locator("#pause-button").click()
    expect(page.locator("#pause-label")).to_have_text("继续")
    page.wait_for_function(
        "id=>samples.at(-1)?.serial>id && samples.at(-1).stop", arg=prior
    )
    sample = page.evaluate("samples.at(-1)")
    assert sample["method"] == "2d" and sample["canRestore"], sample
    sample["game"] = state(page)
    assert sample["game"]["score"] == expected
    return sample


def resume(page):
    old = state(page)["steps"]
    page.locator("#pause-button").click()
    expect(page.locator("#pause-label")).to_have_text("暂停")
    live_frame(page).wait_for_function(
        "n=>JSON.parse(document.querySelector('[data-state]').dataset.state).steps>n+1",
        arg=old,
    )


def screenshot(page, path, history=False):
    # Capture from outside the app. The runtime only stores redraw commands.
    box = page.locator("#timeline-image" if history else "#game-frame").bounding_box()
    png = page.screenshot(path=path, clip=box)
    return Image.open(io.BytesIO(png)).convert("RGB")


def difference(a, b):
    def normalize(image):
        w, h = image.size
        return image.crop((3, 3, w - 3, h - 3)).resize((90, 160))

    return round(
        sum(ImageStat.Stat(ImageChops.difference(normalize(a), normalize(b))).mean) / 3,
        3,
    )


def restore(page, target):
    current = live_frame(page)
    expect(page.locator("#timeline-restore")).to_be_enabled()
    page.locator("#timeline-restore").click()
    expect(page.locator("#timeline-screen")).to_be_hidden(timeout=20000)
    expect(page.locator("#pause-label")).to_have_text("继续")
    expect(page.locator("#timeline-seek")).to_have_attribute("max", str(target["ms"]))
    assert current.is_detached() == target["replay"]
    assert state(page) == target["game"], (state(page), target)
    page.wait_for_timeout(100)
    assert state(page) == target["game"]


def verify(browser, html, edition, kind, out):
    page = browser.new_page(offline=True, viewport={"width": 1440, "height": 940})
    page.set_default_timeout(12000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(html.as_uri())
    page.evaluate(OBSERVE)
    source = (
        fixture("canvas")
        if kind == "canvas"
        else {"name": "dom.html", "mimeType": "text/html", "buffer": DOM}
    )
    page.locator("#file-input").set_input_files(source)
    expect(page.locator("#timeline-prev")).to_be_enabled()
    assert page.locator("#timeline-image").evaluate("el=>el.localName") == "div"
    prefix = f"{edition}-{kind}"
    original = live_frame(page)
    # A trial click also reaches the sandbox's capture-phase input recorder.
    # Check the rendered target without injecting anything into the replay trace.
    original.wait_for_function(
        """id => {
            const data = document.querySelector('[data-state]')?.dataset.state;
            return data && JSON.parse(data).steps >= 3 &&
                document.elementFromPoint(innerWidth * .25, innerHeight * .5)?.id === id;
        }""",
        arg="tile" if kind == "dom" else "board",
    )
    point(page, "#game-frame", 0.25)
    early = pause(page, 1)
    resume(page)
    point(page, "#game-frame", 0.25)
    middle = pause(page, 2)
    baseline = screenshot(page, out / f"{prefix}-original.png")
    resume(page)
    point(page, "#game-frame", 0.75)
    latest = pause(page, 12)
    changed = screenshot(page, out / f"{prefix}-live.png")

    # First-ever seek in this session and 20 back-and-forth seeks. Every
    # measured request targets a different recorded point from the last.
    first = page.evaluate(MEASURE, [middle])[0]
    assert first["method"] == "2d", first
    historic = screenshot(page, out / f"{prefix}-redrawn.png", history=True)
    restored_delta = difference(baseline, historic)
    changed_delta = difference(changed, historic)
    assert restored_delta < 3 and changed_delta > 4, (
        prefix,
        restored_delta,
        changed_delta,
    )
    warm = page.evaluate(MEASURE, [early, latest, early, middle] * 5)
    assert all(row["method"] == "2d" for row in warm)
    assert state(page) == latest["game"] and not original.is_detached()
    expect(page.locator("#replay-candidate")).to_have_count(0)
    page.locator("#timeline-live").click()
    expect(original.locator("[data-review-state]")).to_have_count(0)
    assert state(page) == latest["game"]

    # Pick the previous pause by its actual marker, then go further back
    # after continuing down a fresh branch. Verify game data, not raw pixels.
    page.locator("#timeline-marks").select_option(str(middle["serial"]))
    expect(page.locator("#timeline-screen")).to_have_attribute(
        "data-rendered", str(middle["serial"])
    )
    restore(page, middle)
    resume(page)
    point(page, "#game-frame", 0.25)
    branch = pause(page, 3)
    assert branch["serial"] > latest["serial"]
    older = page.evaluate(MEASURE, [early])[0]
    restore(page, early)
    resume(page)
    point(page, "#game-frame", 0.75)
    final = pause(page, 11)
    assert final["serial"] > branch["serial"]
    packets = page.evaluate("samples")
    assert all(p["stateOnly"] and not p["hasBlob"] for p in packets)
    assert not errors, errors
    page.close()
    return {
        "viewport": middle["viewport"],
        "firstSeek": first,
        "warmSeek": summary(warm),
        "warmSamples": warm,
        "earlierPauseAfterBranch": older,
        "imageMeanAbsoluteError": {
            "previousVsRedrawn": restored_delta,
            "liveVsRedrawn": changed_delta,
        },
        "restore": "automatic" if middle["replay"] else "snapshot",
        "scores": [
            early["game"]["score"],
            middle["game"]["score"],
            latest["game"]["score"],
            middle["game"]["score"],
            branch["game"]["score"],
            early["game"]["score"],
            final["game"]["score"],
        ],
        "packets": len(packets),
        "blobs": 0,
        "peakEstimatedStateBytes": max(p["bytes"] for p in packets),
        "pageErrors": errors,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=ROOT / "evidence/state-timeline/2d")
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    report = {
        "offline": True,
        "hostViewport": [1440, 940],
        "timing": "Host input dispatch to data-rendered confirmation, then two host RAFs. Nearest rank.",
        "hashes": {},
        "results": {},
    }
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        report["browser"] = browser.version
        try:
            for edition, path in [
                ("full", WORKBENCH),
                ("lite", WORKBENCH.with_name("playable-workbench-lite.html")),
            ]:
                report["hashes"][edition] = hashlib.sha256(
                    path.read_bytes()
                ).hexdigest()
                for kind in ("dom", "canvas"):
                    key = f"{edition}-{kind}"
                    result = verify(browser, path, edition, kind, out)
                    report["results"][key] = result
                    print(key, result["firstSeek"], result["warmSeek"], flush=True)
        finally:
            browser.close()
    (out / "report.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding="utf8"
    )


if __name__ == "__main__":
    main()

"""Scrub across an actual sand-bucket launch in an offline 沙画接接乐 R7 package."""

import argparse
import base64
import hashlib
import io
import json
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT, WORKBENCH, live_frame, read_export
from verify_state_2d import MEASURE, summary

OBSERVE = """() => {
  window.stops = [];
  window.trace = {points: 0, cached: 0, replay: [], inputs: 0, gaps: [], ordinary: []};
  document.querySelector('#timeline-seek').addEventListener('input', () => ++trace.inputs);
  addEventListener('message', ({source, data}) => {
    if (data?.channel !== 'playable-review-v1') return;
    if (['replayPlan', 'replayProgress', 'replayTraceRequest', 'rewindReady', 'rewindFailed'].includes(data.type))
      trace.replay.push(data.type);
    if (source !== document.querySelector('#game-frame')?.contentWindow ||
        data.type !== 'recordedFrame') return;
    const q = data.payload;
    trace.points++;
    if (q.localState || q.blob) trace.cached++;
    if (!q.stop && !(stops.length === 1 && q.localState)) return;
    const nodes = q.objectData ? JSON.parse(q.objectData).nodes : [];
    const buckets = nodes.filter(n => n.name.startsWith('沙桶 '));
    const bucket = buckets.find(n => n.name.startsWith('沙桶 1排1列'));
    const surfaces = nodes.filter(n => ['沙画区域','输送机'].includes(n.name));
    if (!q.stop) {
      if (!bucket || surfaces.length !== 2) trace.gaps.push(q.serial);
      else if (!bucket.visible && !q.highlight)
        trace.ordinary.push({serial:q.serial, ms:q.metrics.elapsedMs});
      return;
    }
    stops.push({serial:q.serial, ms:q.metrics.elapsedMs, frame:q.metrics.frame, surfaces,
      viewport:q.viewport, method:q.localState, bucket, buckets:buckets.length});
  });
}"""
FROZEN = """() => [performance.now(), document.querySelector('#game').dataset.collected,
                    document.querySelector('#rack button[data-id="0"]').hidden]"""


def pause(page, index):
    page.locator("#pause-button").click()
    page.wait_for_function("n => stops.length >= n", arg=index)
    return page.evaluate("stops.at(-1)")


def bucket_error(reference, actual, sample):
    """Compare only the changed rack slot, in viewport-relative coordinates."""
    b = sample["bucket"]["bounds"]
    view = sample["viewport"]
    total = 0
    for i in range(20):
        for j in range(20):
            x = (b["x"] + (i + 0.5) / 20 * b["w"]) / view["width"]
            y = (b["y"] + (j + 0.5) / 20 * b["h"]) / view["height"]
            a, z = (
                image.getpixel((int(x * image.width), int(y * image.height)))[:3]
                for image in (reference, actual)
            )
            total += sum(abs(u - v) for u, v in zip(a, z))
    return round(total / (20 * 20 * 3), 2)


def thumbnail(loc, serial, path):
    expect(loc).to_have_attribute("data-serial", str(serial))
    target = loc.locator("canvas:visible, img:visible")
    expect(target).to_be_visible()
    data = target.screenshot(path=path)
    with Image.open(io.BytesIO(data)) as im:
        colors = len(im.getcolors(maxcolors=im.width * im.height))
        assert colors > 200, (serial, path, colors)
    expect(target).to_have_attribute("data-kind", "录制画面")
    expect(target).to_have_attribute("data-serial", str(serial))
    return {
        "serial": serial,
        "kind": target.get_attribute("data-kind"),
        "colors": colors,
    }


def pick(page, sample, node):
    b = node["bounds"]
    v = sample["viewport"]
    box = page.locator("#timeline-image").bounding_box()
    page.mouse.click(
        box["x"] + (b["x"] + b["w"] / 2) / v["width"] * box["width"],
        box["y"] + (b["y"] + b["h"] / 2) / v["height"] * box["height"],
    )
    expect(page.locator("#history-name")).to_have_text(node["name"])
    selected = page.locator("#tree-list .tree-item[aria-pressed=true]")
    expect(selected).to_have_attribute("data-node-id", str(node["id"]))


def verify(page, args, result):
    out = args.out
    loc = page.locator
    page.set_default_timeout(12000)
    page.on("pageerror", lambda err: result["errors"].append(str(err)))
    page.goto(args.html.resolve().as_uri())
    page.evaluate(OBSERVE)
    loc("#file-input").set_input_files(args.game.resolve())
    page.frame_locator("#game-frame").locator('#game[data-ready="true"]').wait_for(
        timeout=60000
    )
    game = live_frame(page)
    if args.landscape:
        loc("#aspect-ratio").select_option("landscape")
        game.wait_for_function("innerWidth > innerHeight")
    first = game.locator('#rack button[data-id="0"]')
    expect(first).to_have_attribute("aria-disabled", "false")
    page.wait_for_function("trace.points >= 6")
    pre = pause(page, 1)
    before = Image.open(
        io.BytesIO(loc("#game-frame").screenshot(path=out / "before.png"))
    )
    assert pre["buckets"] == 18 and pre["bucket"]["visible"], pre
    loc("#pause-button").click()
    expect(loc("#pause-label")).to_have_text("暂停")
    first.click()
    game.wait_for_function("+document.querySelector('#game').dataset.finished >= 1")
    expect(first).to_be_hidden()
    post = pause(page, 2)
    after = Image.open(
        io.BytesIO(loc("#game-frame").screenshot(path=out / "after.png"))
    )
    frozen = game.evaluate(FROZEN)
    assert int(frozen[1]) > 0 and frozen[2] and not post["bucket"]["visible"]
    result.update(
        before=pre,
        after=post,
        collected=int(frozen[1]),
        trace=page.evaluate("trace"),
        playDisabled=loc("#timeline-play").is_disabled(),
    )
    seek = loc("#timeline-seek")
    x0, x1, y = seek.evaluate("""s => {
        const r=s.getBoundingClientRect();
        const ratio=(stops[0].ms-s.min)/(s.max-s.min);
        return [r.x+5.5+ratio*(r.width-11), r.right-3, r.y+r.height/2]
    }""")
    attachments = []
    page.on("frameattached", lambda f: attachments.append(f.name))
    page.mouse.move(x0, y)
    hint = loc("#timeline-hint")
    expect(hint).to_be_visible()
    if result["playDisabled"]:
        page.screenshot(path=out / "disabled.png")
        result["thumbnailVisible"] = (
            hint.locator("canvas:visible, img:visible").count() > 0
        )
        raise AssertionError("No local timeline playback after a bucket launch")

    hover_serial = int(hint.get_attribute("data-serial"))
    result["hover"] = thumbnail(hint, hover_serial, out / "hover.png")
    assert abs(hover_serial - pre["serial"]) <= 1
    card = loc("#timeline-keys .tl-key").last
    result["key"] = thumbnail(card, post["serial"], out / "key.png")
    page.mouse.move(x1, y)
    page.mouse.down()
    page.mouse.move(x0, y, steps=14)
    page.mouse.up()
    screen = loc("#timeline-screen")
    page.mouse.move(10, 10)
    page.wait_for_function("""() => {
        const shown = document.querySelector('#timeline-screen').dataset.rendered;
        return shown && shown === document.querySelector('#timeline-image').dataset.serial;
    }""")
    # A single slider pixel may cover more than one sample. Resolve the exact
    # pause point from the marks list after verifying the physical drag.
    result["dragSerial"] = int(screen.get_attribute("data-rendered"))
    assert abs(result["dragSerial"] - pre["serial"]) <= 1
    loc("#timeline-marks").select_option(str(pre["serial"]))
    expect(screen).to_have_attribute("data-rendered", str(pre["serial"]))
    expect(screen).to_have_attribute("data-method", "2d")
    expect(screen).to_have_attribute("data-picture", "true")
    image = loc("#timeline-image")
    past = Image.open(io.BytesIO(image.screenshot(path=out / "history.png")))
    errors = result["bucketMAE"] = {
        "pastVsBefore": bucket_error(before, past, pre),
        "pastVsAfter": bucket_error(after, past, pre),
        "beforeVsAfter": bucket_error(before, after, pre),
    }
    assert (
        errors["beforeVsAfter"] > 15
        and errors["pastVsBefore"] < errors["pastVsAfter"] * 0.65
    ), errors
    assert len(pre["surfaces"]) == 2
    result["hits"] = []
    for node in [*pre["surfaces"], pre["bucket"]]:
        pick(page, pre, node)
        result["hits"].append(node["name"])
    page.screenshot(path=out / "picked.png")
    loc("#history-save").click()
    loc("#history-propose").click()
    editor = loc("#history-edit-dialog")
    axis = editor.locator("[data-field=position][data-axis=x]")
    axis.fill("7")
    loc("#history-edit-note").fill("历史候桶架的首桶向右调整 7 像素，供复核。")
    loc("#history-edit-save").click()
    expect(editor).to_be_hidden()
    records = read_export(page)["sessions"][0]["records"]
    for kind in ("annotation", "historyProposal"):
        row = next(r for r in reversed(records) if r["kind"] == kind)
        assert row["recordedFrame"] == pre["serial"] and row["elapsedMs"] == pre["ms"]
        assert row["target"]["id"] == pre["bucket"]["id"]
        result[kind] = {"serial": row["recordedFrame"], "id": row["target"]["id"]}
        if kind == "historyProposal":
            assert (
                row["status"] == "pending"
                and row["transforms"][0]["after"]["position"][0] == 7
            )
        if kind == "annotation":
            photo = row["screenshot"]["dataUrl"]
            assert photo.startswith("data:image/jpeg;base64,")
            jpeg = base64.b64decode(photo.split(",", 1)[1], validate=True)
            (out / "annotation.jpg").write_bytes(jpeg)
            with Image.open(io.BytesIO(jpeg)) as recorded:
                errors["annotationVsBefore"] = bucket_error(before, recorded, pre)
                assert errors["annotationVsBefore"] < errors["pastVsAfter"] * 0.65, (
                    errors
                )
    # Export a local pending suggestion only. Never submit an approval decision.
    loc("[data-work=packages]").click()
    loc("#pkg-check").click()
    expect(loc("#pkg-replay-picture")).to_be_visible()
    loc("#pkg-include-replay").check()
    loc("#pkg-approval").screenshot(path=out / "approval.png")
    with page.expect_download() as saved:
        loc("#pkg-history-export").click()
    payload = Path(saved.value.path()).read_bytes()
    (out / "pending.json").write_bytes(payload)
    pending = json.loads(payload)
    ref = pending["preview_reference"]
    assert pending["html_sha256"] == result["gameSha256"]
    assert (
        ref["recorded_frame"]
        == pre["serial"]
        == pending["history_proposals"][0]["recordedFrame"]
    )
    assert ref["source"] == "preview-recording" and ref["image"] == photo
    result["proposalPictureMatchesAnnotation"] = True
    loc("[data-work=review]").click()
    ordinary = result["trace"]["ordinary"]
    assert ordinary and not result["trace"]["gaps"], result["trace"]
    anchor = ordinary[len(ordinary) // 2]
    result["ordinarySeek"] = page.evaluate(MEASURE, [anchor])[0]
    pick(page, pre, pre["surfaces"][0])
    timings = page.evaluate(MEASURE, [post, pre] * 6)
    result["warmSeek"] = summary(timings)
    loc("#timeline-rate").select_option("8")
    loc("#timeline-play").click()
    expect(screen).to_have_attribute("data-rendered", str(post["serial"]))
    replayed = Image.open(io.BytesIO(image.screenshot(path=out / "replayed.png")))
    errors["replayedVsAfter"] = bucket_error(after, replayed, pre)
    assert errors["replayedVsAfter"] < errors["beforeVsAfter"] * 0.65, errors
    loc("#timeline-live").click()
    expect(screen).to_be_hidden()
    assert live_frame(page) == game and game.evaluate(FROZEN) == frozen
    result.update(
        trace=page.evaluate("trace"), framesAdded=attachments, liveRestored=True
    )
    assert not result["trace"]["replay"] and not attachments and not result["errors"], (
        result
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--html", type=Path, default=WORKBENCH)
    parser.add_argument("--game", type=Path, required=True)
    parser.add_argument("--landscape", action="store_true")
    parser.add_argument(
        "--out", type=Path, default=ROOT / "evidence/timeline-1216/sand/latest"
    )
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            channel="chrome", args=["--enable-unsafe-swiftshader"]
        )
        page = browser.new_page(offline=True, viewport={"width": 1500, "height": 980})
        result = {
            "workbenchSha256": hashlib.sha256(args.html.read_bytes()).hexdigest(),
            "gameSha256": hashlib.sha256(args.game.read_bytes()).hexdigest(),
            "chrome": browser.version,
            "offline": True,
            "errors": [],
            "ok": False,
        }
        try:
            verify(page, args, result)
            assert (
                result["workbenchSha256"]
                == hashlib.sha256(args.html.read_bytes()).hexdigest()
            )
            result["ok"] = True
        except Exception:
            page.screenshot(path=args.out / "failure.png")
            raise
        finally:
            browser.close()
            report = json.dumps(result, ensure_ascii=False, indent=2)
            (args.out / "report.json").write_text(report + "\n", encoding="utf-8")
            print(report)

"""Undo each single-frame edit and check the rendered frame, exported notes and paused live game."""

import argparse
import hashlib
import io
import json
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT, WORKBENCH, live_frame, read_export
from verify_cocos_replay import RV, walk
from verify_editable_replay import gesture, pixels
from verify_html_replay import fixture, point
from verify_state_2d import DOM, MEASURE, OBSERVE, resume, state
from verify_state_cocos import MONITOR
from verify_state_cocos import pause as pause_cocos

CASES = ("dom", "canvas", "three", "webgl", "webgl2", "cocos")
STEPS = ("move", "rotate", "scale", "hide", "show")


def record_pair(page, kind, game):
    """Capture two different game states. For Creator, close the pause camera before sampling."""
    loc = page.locator
    if kind == "cocos":
        page.evaluate(MONITOR)
        loc("#file-input").set_input_files(game.resolve())
        expect(loc("#adapter-label")).to_have_text("cocos", timeout=60000)
        frame = live_frame(page)
        frame.wait_for_function(
            "cc.director.getScene().getComponentInChildren('RepairTripFlow')?.screen==='camp'"
        )
        walk(page, 1, False)
        early = pause_cocos(page)
        loc("#pause-button").click()
        frame.wait_for_function("!cc.director.isPaused()", polling=30)
        walk(page, -1, False)
        return early, pause_cocos(page)

    page.evaluate(OBSERVE)
    source = (
        {"name": "dom.html", "mimeType": "text/html", "buffer": DOM}
        if kind == "dom"
        else fixture(kind)
    )
    loc("#file-input").set_input_files(source)
    expect(loc("#timeline-prev")).to_be_enabled()
    frame = live_frame(page)

    def capture(score):
        frame.wait_for_function(
            "n=>JSON.parse(document.querySelector('[data-state]').dataset.state).score===n",
            arg=score,
        )
        previous = page.evaluate("samples.at(-1)?.serial || 0")
        loc("#pause-button").click()
        page.wait_for_function(
            "n=>samples.at(-1)?.stop && samples.at(-1).serial>n", arg=previous
        )
        return page.evaluate("samples.at(-1)")

    if kind == "dom":
        frame.locator("#tile").click()
    else:
        board = frame.locator("#board")
        board.click(
            position=board.evaluate("e=>({x:e.clientWidth/4,y:e.clientHeight/2})")
        )
    early = capture(1)
    resume(page)
    point(page, "#game-frame", 0.75)
    return early, capture(11)


def difference(first, second):
    # No downsampling. A small but missing actor should not disappear in a thumbnail.
    a, b = (Image.open(io.BytesIO(png)).convert("RGB") for png in (first, second))
    assert a.size == b.size
    return sum(ImageStat.Stat(ImageChops.difference(a, b)).mean) / 3


def scene_snapshot(frame):
    # A matching image alone could conceal changes to hidden nodes or other actors.
    scene = frame.evaluate("""() => {
        const result = [];
        const v = a => [a.x, a.y, a.z];
        function visit(n) {
          result.push([n.uuid, n.active, n.activeInHierarchy, ...v(n.position), ...v(n.rotation),
                       n.rotation.w, ...v(n.scale), n.children.length]);
          n.children.forEach(visit);
        }
        visit(cc.director.getScene());
        return result;
    }""")
    return {
        "nodes": len(scene),
        "sha256": hashlib.sha256(json.dumps(scene).encode()).hexdigest(),
    }


def same_values(a, b):
    # groupPatch uses a delta or ratio, which can introduce floating point roundoff.
    if "localVisible" in a:
        return a == b
    return all(
        abs(x - y) <= 1e-7
        for key in ("position", "rotation", "scale")
        for x, y in zip(a[key], b[key], strict=True)
    )


def check_records(page, serial, node):
    records = read_export(page)["sessions"][0]["records"]
    edits = [r for r in records if r.get("historyAction")]
    steps = ["transform"] * 3 + ["visibility"] * 2
    assert [r["historyAction"] for r in edits] == steps + ["undo"] * 5 + [
        "transform"
    ] * 2
    (note,) = [r for r in records if r.get("objectNote")]
    assert note["target"]["transform"] == edits[0]["before"]
    for row in [note, *edits]:
        assert row["kind"] == "annotation" and row["target"]["id"] == node
        assert (
            row["recordedFrame"] == row["target"]["history"]["recordedFrame"] == serial
        )
    for index, key in enumerate(("position", "rotation", "scale")):
        row = edits[index]
        assert row["before"][key] != row["after"][key]
        if index:
            assert same_values(row["before"], edits[index - 1]["after"])
    assert edits[3]["before"]["localVisible"] and not edits[3]["after"]["localVisible"]
    assert (
        edits[4]["after"] == edits[3]["before"]
        and edits[4]["before"] == edits[3]["after"]
    )
    for edit, undo in zip(edits[:5], reversed(edits[5:10])):
        assert edit["id"] == undo["undoOf"]
        assert same_values(edit["before"], undo["after"]) and same_values(
            edit["after"], undo["before"]
        )
    assert edits[10]["before"] == edits[11]["before"] == edits[0]["before"]
    fields = (
        "historyAction",
        "before",
        "after",
        "id",
        "undoOf",
        "recordedFrame",
        "objectNote",
    )
    return [
        {k: row[k] for k in fields if k in row}
        for row in records
        if row.get("historyAction") or row.get("objectNote")
    ]


def verify(page, kind, out, game):
    loc = page.locator
    cocos = kind == "cocos"
    early, later = record_pair(page, kind, game)
    frame = live_frame(page)

    def clock():
        result = {"ms": frame.evaluate("performance.now()")}
        if cocos:
            result["frames"] = frame.evaluate("cc.director.getTotalFrames()")
            result["paused"] = frame.evaluate("cc.director.isPaused()")
        return result

    def snapshot():
        data = frame.evaluate(RV) if cocos else state(page)
        return {
            "clock": clock(),
            "game": data,
            **({"scene": scene_snapshot(frame)} if cocos else {}),
        }

    def seek(sample):
        page.evaluate(MEASURE, [sample])
        expect(loc("#timeline-image")).to_have_attribute(
            "data-serial", str(sample["serial"])
        )
        expect(loc("#timeline-screen[data-edited]")).to_have_count(0)

    def select():
        if cocos:
            loc("#tree-search").fill("CampPlayerController")
            player = loc("#tree-list .tree-item")
            expect(player).to_have_count(1)
            player.click()
        else:
            point(page, "#timeline-image", 0.25)
        expect(loc("#history-edit-label")).to_have_text("单帧编辑")
        expect(loc(".history-box")).to_have_count(1)
        expect(loc("#history-undo")).to_be_disabled()
        return loc(".history-box").get_attribute("data-node-id")

    live = pixels(page, out, "live", True)
    paused = snapshot()
    seek(later)
    other = pixels(page, out, "other")
    seek(early)
    node = select()
    baseline = pixels(page, out, "original")
    assert difference(baseline, other) > 0.1, "test needs distinct historical frames"
    report = {
        "serial": early["serial"],
        "otherSerial": later["serial"],
        "method": loc("#timeline-screen").get_attribute("data-method"),
        "engine": frame.evaluate("cc.ENGINE_VERSION") if cocos else kind,
        "object": node,
        "before": paused,
        "changes": {},
        "undo": {},
    }
    shots = [baseline]
    for step in STEPS:
        if step in ("hide", "show"):
            loc("#tree-list .primary-selection .tree-visibility").click()
            expect(loc(".history-box")).to_have_count(int(step == "show"))
        else:
            gesture(
                page, step, 50 if step == "move" else 30, -15 if step == "scale" else 0
            )
        after = pixels(page, out, step)
        error = report["changes"][step] = round(difference(shots[-1], after), 4)
        assert error > 0.1, (step, error)
        assert clock() == paused["clock"]
        shots.append(after)
    assert difference(shots[-1], shots[-3]) < 0.1
    loc("#object-note-button").click()
    loc("#object-note-text").fill("对照历史原值")
    loc("#object-note-save").click()
    expect(loc("#object-note-dialog")).to_be_hidden()
    page.screenshot(path=out / "editor.png")
    for index, step in enumerate(reversed(STEPS)):
        expect(loc("#history-undo")).to_be_enabled()
        if index % 2:
            page.keyboard.press("Control+z")
        else:
            loc("#history-undo").click()
        shots.pop()
        undo = pixels(page, out, "undo-" + step)
        error = report["undo"][step] = round(difference(shots[-1], undo), 4)
        assert error < 0.1, (step, error)
    expect(loc("#history-undo")).to_be_disabled()
    expect(loc("#timeline-screen[data-edited]")).to_have_count(0)
    gesture(page, "move", 40, 0)
    expect(loc("#timeline-screen[data-edited]")).to_have_count(1)
    seek(later)
    report["otherDelta"] = difference(other, pixels(page, out, "other-after"))
    seek(early)
    report["revisitDelta"] = difference(baseline, pixels(page, out, "revisit"))
    assert max(report["otherDelta"], report["revisitDelta"]) == 0
    assert select() == node
    gesture(page, "move", 40, 0)
    expect(loc("#timeline-screen[data-edited]")).to_have_count(1)
    loc("#timeline-live").click()
    expect(loc("#timeline-screen")).to_be_hidden()
    report["liveDelta"] = difference(live, pixels(page, out, "returned", True))
    assert report["liveDelta"] == 0
    assert frame == live_frame(page) and not frame.is_detached()
    report["returned"] = snapshot()
    assert paused == report["returned"], (paused, report["returned"])
    report["records"] = check_records(page, early["serial"], node)
    if cocos:
        assert page.evaluate("candidates") == 0
        loc("#pause-button").click()
        frame.wait_for_function("!cc.director.isPaused()", polling=30)
        walk(page, 1, False)
        assert frame.evaluate(RV)["position"] != paused["game"]["position"]
    else:
        resume(page)
        assert state(page)["steps"] > paused["game"]["steps"]
    report["resumed"] = True
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game", type=Path, help="Optional Cocos RV daytime HTML")
    parser.add_argument("--out", type=Path, default=ROOT / "evidence/replay-matrix")
    parser.add_argument("--kind", choices=CASES)
    args = parser.parse_args()
    if args.kind == "cocos" and not args.game:
        parser.error("--kind cocos requires --game")
    cases = [args.kind] if args.kind else CASES if args.game else CASES[:-1]
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            channel="chrome", args=["--enable-unsafe-swiftshader"], headless=True
        )
        report = {
            "sha256": hashlib.sha256(WORKBENCH.read_bytes()).hexdigest(),
            "browser": browser.version,
            "offline": True,
            "pixelMetric": "Full screenshot RGB mean absolute error (0-255), excluding workbench overlays",
            "results": {},
        }
        if args.game:
            report["game"] = {
                "file": args.game.name,
                "sha256": hashlib.sha256(args.game.read_bytes()).hexdigest(),
            }
        for kind in cases:
            print(kind, flush=True)
            out = args.out / kind
            out.mkdir(parents=True, exist_ok=True)
            page = browser.new_page(
                offline=True, viewport={"width": 1440, "height": 940}
            )
            page.set_default_timeout(15000)
            errors = []
            page.on("pageerror", lambda e, received=errors: received.append(str(e)))
            try:
                page.goto(WORKBENCH.as_uri())
                assert (
                    hashlib.sha256(WORKBENCH.read_bytes()).hexdigest()
                    == report["sha256"]
                ), "build changed"
                result = verify(page, kind, out, args.game)
                assert not errors, errors
                report["results"][kind] = result
                (args.out / "report.json").write_text(
                    json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8"
                )
                print(
                    result["changes"], result["undo"], result["liveDelta"], flush=True
                )
            except Exception:
                page.screenshot(path=out / "failure.png")
                raise
            finally:
                page.close()
        browser.close()


if __name__ == "__main__":
    main()

"""Inspect the rendered pixels, excluding selection boxes, during real W/E/R gestures."""

import argparse
import hashlib
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame
from verify_cocos_replay import RV, walk
from verify_html_replay import fixture, point
from verify_state_2d import DOM, MEASURE, OBSERVE, resume, state
from verify_state_cocos import MONITOR
from verify_state_cocos import pause as pause_cocos
from verify_world_camera import difference


def wait_draw(page):
    page.wait_for_function("!document.querySelector('#timeline-screen').hasAttribute('data-edit-pending')")
    page.evaluate("() => new Promise(r => requestAnimationFrame(()=>requestAnimationFrame(r)))")


def pixels(page, out, name, live=False):
    # Hide only editor chrome. A moving highlight or a gizmo alone must
    # never qualify as changed pixels in the game.
    wait_draw(page)
    rect = page.locator("#game-frame" if live else "#timeline-image").bounding_box()
    return page.screenshot(
        clip=rect,
        path=out / (name + ".png"),
        style="""
      #history-highlights,.rv-gizmo,.pick-preview,#selection-box,.selection-peer,#object-note-button {
        visibility:hidden!important;transition:none!important
      }
    """,
    )


def gesture(page, tool, dx, dy, during=None, cancel=False):
    page.locator('button[data-tool="' + tool + '"]').click()
    sel = '#timeline-screen .rv-handle[data-tool="' + tool + '"]'
    if tool == "rotate":
        handles = page.locator(sel + " .rv-hit-ring")
        expect(handles.first).to_be_visible()
        # Pick an exposed spot on the largest projected ring.
        x, y, dx, dy = handles.evaluate_all("""rings=>{
          const r=rings.sort((a,b)=>b.getTotalLength()-a.getTotalLength())[0];
          const at=f=>r.getPointAtLength(r.getTotalLength()*f).matrixTransform(r.getScreenCTM());
          const p=at(.04),q=at(.21);
          return [p.x,p.y,q.x-p.x,q.y-p.y]
        }""")
    else:
        axis = "uniform" if tool == "scale" else "x"
        handle = page.locator(sel + '[data-axis="' + axis + '"] .rv-hit-area')
        expect(handle).to_be_visible()
        x, y = handle.evaluate("e=>{const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]}")
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx, y + dy, steps=8)
    if during:
        during()
    if cancel:
        page.keyboard.press("Escape")
    page.mouse.up()
    wait_draw(page)


def run(browser, kind, out, game=None):
    out.mkdir(parents=True, exist_ok=True)
    p = browser.new_page(offline=True, viewport={"width": 1440, "height": 940})
    p.set_default_timeout(15000)
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.goto(WORKBENCH.as_uri())
    loc = p.locator
    cocos = kind == "cocos"
    p.evaluate(MONITOR if cocos else OBSERVE)
    if cocos:
        loc("#file-input").set_input_files(game.resolve())
        expect(loc("#adapter-label")).to_have_text("cocos", timeout=60000)
        original = live_frame(p)
        original.wait_for_function(
            "cc.director.getScene().getComponentInChildren('RepairTripFlow')?.screen==='camp'"
        )
        walk(p, 1, False)
        early = pause_cocos(p)
        loc("#pause-button").click()
        original.wait_for_function("!cc.director.isPaused()", polling=30)
        walk(p, -1, False)
        later = pause_cocos(p)
    else:
        source = (
            fixture(kind) if kind != "dom" else {"name": "dom.html", "mimeType": "text/html", "buffer": DOM}
        )
        loc("#file-input").set_input_files(source)
        expect(loc("#timeline-prev")).to_be_enabled()
        original = live_frame(p)

        def capture(u, score):
            if kind == "dom" and score == 1:
                original.locator("#tile").click()
            elif kind != "dom":
                canvas = original.locator("#board")
                canvas.click(
                    position=canvas.evaluate("(el,u)=>({x:el.clientWidth*u,y:el.clientHeight/2})", u)
                )
            else:
                point(p, "#game-frame", u)
            original.wait_for_function(
                "v=>JSON.parse(document.querySelector('[data-state]').dataset.state).score===v", arg=score
            )
            prior = p.evaluate("samples.at(-1)?.serial||0")
            loc("#pause-button").click()
            p.wait_for_function("n=>samples.at(-1).stop && samples.at(-1).serial>n", arg=prior)
            return p.evaluate("samples.at(-1)")

        early = capture(0.25, 1)
        resume(p)
        later = capture(0.75, 11)

    def seek(sample):
        if cocos:
            p.evaluate("s=>seekState(s)", sample)
        else:
            p.evaluate(MEASURE, [sample])
        expect(loc("#timeline-image")).to_have_attribute("data-serial", str(sample["serial"]))

    def data():
        return original.evaluate(RV) if cocos else state(p)

    def select():
        if cocos:
            loc("#tree-search").fill("CampPlayerController")
            player = loc("#tree-list .tree-item")
            expect(player).to_have_count(1)
            player.click()
        else:
            point(p, "#timeline-image", 0.25)
        expect(loc("#history-edit-label")).to_have_text("单帧编辑")
        expect(loc(".history-box")).to_have_count(1)
        return loc(".history-box").get_attribute("data-node-id")

    live = data()
    clock = original.evaluate("performance.now()")
    current = pixels(p, out, "live", True)
    seek(early)
    node = select()
    if kind == "canvas":
        assert node.startswith("draw:"), node
    baseline = pixels(p, out, "original")
    values = loc("#history-fields").inner_text()
    report = {"serial": early["serial"], "id": node}

    def during_drag():
        expect(loc("#timeline-screen[data-edited]")).to_have_count(1)
        report["dragPixels"] = difference(baseline, pixels(p, out, "drag"))
        assert report["dragPixels"] > 0.15, report

    gesture(p, "move", 50, 0, during_drag, cancel=True)
    assert difference(baseline, pixels(p, out, "cancel")) < 0.1
    gesture(p, "move", 50, 0, during_drag)
    moved = pixels(p, out, "moved")
    expect(loc("#history-edit-label")).to_have_text("修改预览")
    if not cocos:
        loc("#pick-button").click()
        box = loc(".history-box").bounding_box()
        p.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        expect(loc(".history-box")).to_have_attribute("data-node-id", node)
    gesture(p, "rotate", 0, 0)
    rotated = pixels(p, out, "rotated")
    gesture(p, "scale", 30, -15)
    scaled = pixels(p, out, "scaled")
    p.screenshot(path=out / "editor.png")
    expect(loc("#history-fields")).to_have_text(values, use_inner_text=True)
    eye = loc("#tree-list .primary-selection .tree-visibility")
    eye.click()
    hidden = pixels(p, out, "hidden")
    expect(loc(".history-box")).to_have_count(0)
    eye.click()
    shown = pixels(p, out, "shown")
    for label, before, after in [
        ("move", baseline, moved),
        ("rotate", moved, rotated),
        ("scale", rotated, scaled),
        ("hide", scaled, hidden),
    ]:
        report[label] = round(difference(before, after), 4)
        assert report[label] > 0.1, (kind, label, report)
    assert difference(scaled, shown) < 0.1
    loc("#history-compare").click()
    report["originalDelta"] = difference(baseline, pixels(p, out, "compare"))
    assert report["originalDelta"] < 0.1, report
    loc("#history-compare").click()
    assert difference(scaled, pixels(p, out, "edited")) < 0.1
    loc("#history-undo").click()
    assert difference(hidden, pixels(p, out, "undo")) < 0.1
    seek(later)
    seek(early)
    assert difference(baseline, pixels(p, out, "revisited")) < 0.1
    assert select() == node
    if kind == "canvas":
        # A parent canvas and a selected draw both move exactly once.
        parent = loc(".tree-item").filter(has_text="canvas#board").first
        left = loc(".history-box").bounding_box()["x"]
        parent.click(modifiers=["Control"])
        expect(loc(".history-box")).to_have_count(2)
        gesture(p, "move", 28, 0)
        child = loc('.history-box[data-node-id="' + node + '"]')
        assert abs(child.bounding_box()["x"] - left - 28) < 2
        eye.click()
        wait_draw(p)
        expect(child).to_have_count(0)
        child_eye = loc('.tree-visibility[data-node-id="' + node + '"]')
        expect(child_eye).to_have_attribute("data-visibility", "inherited")
        eye.click()
        wait_draw(p)
        expect(child).to_have_count(1)
        report["parentAndChild"] = True
    if kind == "three":
        # Repeatedly switching the primary mesh must not reuse old projections.
        gesture(p, "move", 40, 0)
        left = loc(".history-box").bounding_box()["x"]
        loc("#pick-button").click()
        point(p, "#timeline-image", 0.75)
        expect(loc("#history-name")).to_have_text("Right tile")
        gesture(p, "move", -18, 0)
        loc('.tree-item[data-node-id="' + node + '"]').click()
        expect(loc("#history-name")).to_have_text("Left tile")
        assert abs(loc(".history-box").bounding_box()["x"] - left) < 1
        report["reselected"] = True
    gesture(p, "move", 40, 0)
    loc("#timeline-live").click()
    expect(loc("#timeline-screen")).to_be_hidden()
    report["liveDelta"] = difference(current, pixels(p, out, "returned", True))
    assert report["liveDelta"] < 0.2, report
    assert not original.is_detached() and data() == live
    assert original.evaluate("performance.now()") == clock
    assert not errors, errors
    loc("#pause-button").click()
    if cocos:
        walk(p, 1, False)
    else:
        original.wait_for_function(
            "v=>JSON.parse(document.querySelector('[data-state]').dataset.state).steps>v", arg=live["steps"]
        )
    assert data() != live
    report["resumed"] = True
    p.close()
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--game", type=Path, help="Cocos RV daytime game")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--kind", choices=["dom", "canvas", "three", "webgl", "webgl2", "cocos"])
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        report = {
            "sha256": hashlib.sha256(WORKBENCH.read_bytes()).hexdigest(),
            "browser": browser.version,
            "results": {},
        }
        kinds = ["dom", "canvas", "three", "webgl", "webgl2"] + (["cocos"] if args.game else [])
        for key in [args.kind] if args.kind else kinds:
            print(key, flush=True)
            result = run(browser, key, args.out / key, args.game)
            report["results"][key] = result
            print(result, flush=True)
            (args.out / "report.json").write_text(json.dumps(report, indent=2), encoding="utf8")
        browser.close()

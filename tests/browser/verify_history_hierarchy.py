"""Offline DOM test for isolated hierarchy selection during pause and historical playback."""

import argparse
import hashlib
import io
import json
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, annotation_image, live_frame, read_export

GAME = b"""<!doctype html><style>
body {margin:0; background:#152030}
button {position:absolute; left:10%; top:12%; width:30%; height:26%; background:#daedff}
#bravo, #fresh, #delta {left:60%} #charlie, #delta {top:60%}
#bravo {background:#ffdb65} #fresh {background:#65efaa}
</style>
<button id="alpha">Alpha</button>
<button id="bravo">Bravo</button>
<button id="charlie">Charlie</button>
<button id="delta">Delta</button>
<script>
window.clicks=0;
document.addEventListener('click', e=>{
  ++window.clicks;
  if(e.target.id==='bravo'){
    const fresh=document.createElement('button');
    fresh.id='fresh'; fresh.textContent='Fresh';
    e.target.replaceWith(fresh);
  }
});
</script>"""

CENTRES = {
    "alpha": (0.25, 0.25),
    "bravo": (0.75, 0.25),
    "charlie": (0.25, 0.73),
    "delta": (0.75, 0.73),
    "fresh": (0.75, 0.25),
}
LIVE_DRAFT_X = "41"


def point(page, surface, name):
    rect = page.locator(surface).bounding_box()
    u, v = CENTRES[name]
    page.mouse.click(rect["x"] + u * rect["width"], rect["y"] + v * rect["height"])


def tree_item(page, name):
    return page.locator("#tree-list .tree-item").filter(
        has=page.get_by_text("button#" + name, exact=True)
    )


def selected(page, *names):
    expect(page.locator('#tree-list .tree-item[aria-pressed="true"]')).to_have_count(len(names))
    for name in names:
        expect(tree_item(page, name)).to_have_attribute("aria-pressed", "true")


def check_tool(page):
    pick = page.locator("#pick-button")
    expect(pick).to_have_count(1)
    expect(page.locator('[data-tool="hand"]')).to_have_count(1)
    expect(pick).to_have_attribute("data-tool", "hand")
    expect(pick).to_be_enabled()
    expect(pick).to_have_attribute("aria-pressed", "true")
    page.locator("#brush-button").click()
    expect(page.locator("#brush-layer")).to_be_visible()
    expect(pick).to_have_attribute("aria-pressed", "false")
    page.keyboard.press("q")
    expect(page.locator("#brush-layer")).to_be_hidden()
    expect(page.locator("#brush-button")).to_have_attribute("aria-pressed", "false")
    expect(pick).to_have_attribute("aria-pressed", "true")


def live_state(game):
    return game.evaluate("""() => ({
        now:performance.now(), clicks:window.clicks,
        buttons:[...document.querySelectorAll('button')].map(b=>b.id),
        layout:[...document.querySelectorAll('button')].map(b=>{
            const box=b.getBoundingClientRect();
            return [b.id, b.style.cssText, getComputedStyle(b).visibility, box.x, box.y, box.width, box.height];
        })
    })""")


def check_history_properties(page):
    loc = page.locator
    expect(loc("#history-inspection :is(form, input)")).to_have_count(0)
    expect(loc("#history-inspection")).not_to_contain_text("局部变换")
    expect(loc("#inspect-content #transform-form")).to_have_count(1)
    expect(loc("#transform-form")).to_be_hidden()
    expect(loc("#transform-position-x")).to_have_value(LIVE_DRAFT_X)
    for label, value in [("局部位置", "0 0 0"), ("旋转 °", "0 0 0"), ("缩放", "1 1 1")]:
        field = loc(f'#history-fields dt:text-is("{label}") + dd')
        expect(field).to_be_visible()
        expect(field).to_have_text(value)


def verify_history_edits(page, target, out):
    loc = page.locator
    tree_item(page, "alpha").click()
    selected(page, "alpha")
    check_history_properties(page)
    loc("#history-name").click()
    for key, tool in (("e", "rotate"), ("r", "scale"), ("w", "move")):
        page.keyboard.press(key)
        expect(loc(f'button[data-tool="{tool}"]')).to_have_attribute("aria-pressed", "true")
        expect(loc(f'#timeline-screen .rv-handle[data-tool="{tool}"]').first).to_be_visible()
    handle = loc("#timeline-screen .rv-handle[data-tool=move][data-axis=x] .rv-hit-area")

    def drag_x(distance):
        expect(handle).to_be_visible()
        box = handle.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + distance, y, steps=7)
        page.mouse.up()
        check_history_properties(page)

    def proposed_x():
        loc("#history-propose").click()
        fields = loc("#history-edit-transforms [data-field=position][data-axis=x]")
        values = [float(field.input_value()) for field in fields.all()]
        loc("#history-edit-cancel").click()
        return values

    drag_x(22)
    (moved,) = proposed_x()
    assert moved > 0, moved
    if out:
        page.screenshot(path=out / "move.png")
    page.keyboard.press("q")
    expect(loc("#pick-button")).to_have_attribute("aria-pressed", "true")
    expect(handle).to_be_hidden()

    # Gizmo suggestions accumulate independently of the read-only recorded properties.
    row = loc("#tree-list .tree-row").filter(has=page.get_by_text("button#alpha", exact=True))
    row.hover()
    row.locator(".tree-visibility").click()
    selected(page, "alpha")
    tree_item(page, "charlie").click(modifiers=["Control"])
    selected(page, "alpha", "charlie")
    page.keyboard.press("w")
    drag_x(13)
    grouped, delta = proposed_x()
    assert delta > 0 and grouped == moved + delta
    page.keyboard.press("Control+z")
    assert proposed_x() == [moved, 0]
    page.keyboard.press("Control+z")
    page.keyboard.press("Control+z")
    assert proposed_x() == [0, 0]
    check_history_properties(page)

    records = read_export(page)["sessions"][0]["records"]
    assert not any(r["kind"] in ("transform", "visibility", "undo") for r in records)
    actions = [r for r in records if r.get("historyAction")]
    assert [r["historyAction"] for r in actions] == [
        "transform",
        "visibility",
        "transform",
        "undo",
        "undo",
        "undo",
    ], actions
    for action in actions:
        assert action["kind"] == "annotation" and action["frameSource"] == "recording"
        assert action["recordedFrame"] == target["serial"] and action["elapsedMs"] == target["ms"]
        assert action["target"]["history"]["recordedFrame"] == target["serial"]
        # Move, visibility and undo all refer to the unmodified source picture.
        assert action["screenshot"]["dataUrl"] == actions[0]["screenshot"]["dataUrl"]
    for i, before, after in [(0, 0, moved), (5, moved, 0)]:
        assert actions[i]["target"]["name"] == "button#alpha"
        assert actions[i]["before"]["position"] == [before, 0, 0]
        assert actions[i]["after"]["position"] == [after, 0, 0]
    for action, undo in zip(actions[:3], reversed(actions[3:])):
        assert undo["undoOf"] == action["id"]
    assert actions[1]["target"]["name"] == "button#alpha"
    assert actions[1]["before"]["localVisible"] and not actions[1]["after"]["localVisible"]
    assert not actions[4]["before"]["localVisible"] and actions[4]["after"]["localVisible"]
    for i, expected in [
        (2, {"button#alpha": (moved, grouped), "button#charlie": (0, delta)}),
        (3, {"button#alpha": (grouped, moved), "button#charlie": (delta, 0)}),
    ]:
        assert {r["name"] for r in actions[i]["targets"]} == set(expected)
        actual = {
            r["target"]["name"]: (r["before"]["position"][0], r["after"]["position"][0])
            for r in actions[i]["changes"]
        }
        assert actual == expected, actual
    return {
        "readOnlyProperties": True,
        "liveDraftPreserved": True,
        "shortcuts": "WERQ",
        "handleX": moved,
        "actionOrder": [r["historyAction"] for r in actions],
        "multiSelectionUndo": True,
    }


def screenshot(page, surface, out, name):
    # Read a point inside the replacement button but clear of text and outlines.
    rect = page.locator(surface).bounding_box()
    data = page.screenshot()
    if out:
        (out / (name + ".png")).write_bytes(data)
    with Image.open(io.BytesIO(data)) as image:
        return image.getpixel(
            (int(rect["x"] + 0.67 * rect["width"]), int(rect["y"] + 0.3 * rect["height"]))
        )[:3]


def verify(page, out=None):
    loc = page.locator
    errors = []
    digest = hashlib.sha256(WORKBENCH.read_bytes()).hexdigest()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(9000)
    page.goto(WORKBENCH.as_uri())
    # Retain only a time and serial. All object selection uses the actual UI.
    page.evaluate("""() => {
        window.targetFrame=null;
        addEventListener('message', ({source, data})=>{
            if(source!==document.querySelector('#game-frame')?.contentWindow ||
                data?.type!=='recordedFrame') return;
            const {serial,metrics,objectData,stateOnly}=data.payload;
            if(!targetFrame && stateOnly && objectData?.includes('button#bravo'))
                targetFrame={serial,ms:metrics.elapsedMs};
        });
    }""")
    loc("#file-input").set_input_files(
        {"name": "history-hierarchy.html", "mimeType": "text/html", "buffer": GAME}
    )
    expect(loc("#timeline-play")).to_be_enabled()
    # Let the imported frame finish mounting and take at least two samples
    # before replacing the original element with a real pointer click.
    page.wait_for_function("targetFrame && Number(document.querySelector('#timeline-seek').max)>targetFrame.ms+160")
    target = page.evaluate("targetFrame")
    game = live_frame(page)
    game.locator("#bravo").click()
    expect(game.locator("#bravo")).to_have_count(0)
    expect(game.locator("#fresh")).to_be_visible()
    page.wait_for_function("Number(document.querySelector('#timeline-seek').max)>targetFrame.ms+550")
    loc("#pause-button").click()
    expect(loc("#status-dot")).to_have_attribute("data-state", "paused")
    check_tool(page)
    # The replacement occupies the same rectangle. A historical hit must never
    # resolve against the live game or reuse its current tree.
    point(page, "#game-frame", "fresh")
    expect(loc("#object-name")).to_have_text("button#fresh")
    selected(page, "fresh")
    expect(tree_item(page, "bravo")).to_have_count(0)
    search = loc("#tree-search")
    search.fill("FRESH")
    expect(loc("#tree-list .tree-item")).to_have_count(1)
    selected(page, "fresh")
    search.fill("")
    tree_item(page, "alpha").click()
    tree_item(page, "charlie").click(modifiers=["Shift"])
    selected(page, "alpha", "fresh", "charlie")
    tree_item(page, "fresh").click(modifiers=["Control"])
    selected(page, "alpha", "charlie")
    tree_item(page, "delta").click()
    expect(loc("#object-name")).to_have_text("button#delta")
    selected(page, "delta")
    live_id = tree_item(page, "delta").get_attribute("data-node-id")
    live_field = loc("#transform-position-x").element_handle()
    expect(loc("#inspect-content #transform-position-x")).to_have_value("0")
    live_field.fill(LIVE_DRAFT_X)  # Leave a live draft distinct from the historical values.
    live_step = loc("#transform-step").input_value()
    live_pixel = screenshot(page, "#game-frame", out, "paused")
    assert live_pixel[0] < 140 and live_pixel[1] > 200, live_pixel
    search.fill("delta")
    expect(loc("#tree-list .tree-item")).to_have_count(1)
    frozen = live_state(game)
    assert frozen["clicks"] == 1 and "bravo" not in frozen["buttons"], frozen

    loc("#timeline-seek").evaluate(
        """(slider,ms)=>{
            slider.value=ms;
            slider.dispatchEvent(new Event('input',{bubbles:true}));
        }""",
        target["ms"],
    )
    expect(loc("#timeline-screen")).to_have_attribute("data-rendered", str(target["serial"]))
    expect(search).to_have_value("")
    check_tool(page)
    point(page, "#timeline-image", "bravo")
    expect(loc("#history-name")).to_have_text("button#bravo")
    expect(loc("#history-fields")).to_contain_text("对象 ID")
    check_history_properties(page)
    selected(page, "bravo")
    expect(tree_item(page, "fresh")).to_have_count(0)
    historical_id = tree_item(page, "bravo").get_attribute("data-node-id")
    history_pixel = screenshot(page, "#timeline-image", out, "historical")
    assert history_pixel[0] > 220 and history_pixel[2] < 140, history_pixel
    expect(loc("#history-propose")).to_be_enabled()
    loc("#history-save").click()

    # A tree click must update the inspector and move the overlay to the right object.
    tree_item(page, "alpha").click()
    selected(page, "alpha")
    expect(loc("#history-name")).to_have_text("button#alpha")
    expect(loc(".history-box")).to_have_count(1)
    box = loc(".history-box").bounding_box()
    surface = loc("#timeline-image").bounding_box()
    for axis, size in (("x", "width"), ("y", "height")):
        assert abs((box[axis] + box[size] / 2 - surface[axis]) / surface[size] - 0.25) < 0.02
    tree_item(page, "charlie").click(modifiers=["Shift"])
    selected(page, "alpha", "bravo", "charlie")
    expect(loc(".history-box")).to_have_count(3)
    tree_item(page, "bravo").click(modifiers=["Control"])
    selected(page, "alpha", "charlie")
    expect(loc(".history-box")).to_have_count(2)
    tree_item(page, "delta").click(modifiers=["Control"])
    selected(page, "alpha", "charlie", "delta")
    expect(loc("#history-name")).to_have_text("button#delta")
    expect(loc(".history-box")).to_have_count(3)
    if out:
        page.screenshot(path=out / "multi.png")
    loc("#history-save").click()
    search.fill("bravo")
    expect(loc("#tree-list .tree-item")).to_have_count(1)
    tree_item(page, "bravo").click()
    expect(loc("#history-name")).to_have_text("button#bravo")
    search.fill("")
    selected(page, "bravo")
    expect(tree_item(page, "charlie")).to_be_visible()
    expect(tree_item(page, "fresh")).to_have_count(0)
    loc("#note-text").fill("Removed button in the earlier frame")
    loc("#attach-object").check()
    loc("#add-note").click()
    notes = [r for r in read_export(page)["sessions"][0]["records"] if r["kind"] == "annotation"]
    assert len(notes) == 3, notes
    for row in notes:
        assert row["recordedFrame"] == target["serial"] and row["elapsedMs"] == target["ms"]
        assert row["target"]["history"]["recordedFrame"] == target["serial"]
        assert row["frameSource"] == "recording"
        image = annotation_image(row)
        red, green, blue = image.getpixel((int(image.width * .65), int(image.height * .18)))
        assert red > 220 and green > 180 and blue < 140  # original amber Bravo, never live mint Fresh
    for row in (notes[0], notes[-1]):
        assert row["target"]["name"] == "button#bravo"
        assert str(row["target"]["id"]) == historical_id
    assert {n["name"] for n in notes[1]["targets"]} == {"button#alpha", "button#charlie", "button#delta"}
    assert notes[-1]["text"] == "Removed button in the earlier frame"
    edits = verify_history_edits(page, target, out)

    loc("#timeline-live").click()
    expect(loc("#history-inspection")).to_be_hidden()
    expect(loc(".history-box")).to_have_count(0)
    expect(loc("#object-name")).to_have_text("button#delta")
    expect(tree_item(page, "delta")).to_have_attribute("data-node-id", live_id)
    selected(page, "delta")
    expect(search).to_have_value("delta")
    assert live_field.evaluate(
        "e => e===document.querySelector('#inspect-content #transform-position-x')"
    )
    expect(loc("#transform-form")).to_be_visible()
    expect(loc("#transform-position-x")).to_have_value(LIVE_DRAFT_X)
    live_field.fill("0")
    expect(loc("#transform-step")).to_have_value(live_step)
    expect(loc("#undo-transform")).to_be_disabled()
    search.fill("")
    expect(tree_item(page, "fresh")).to_be_visible()
    expect(tree_item(page, "bravo")).to_have_count(0)
    expect(loc("#pick-button")).to_have_attribute("aria-pressed", "true")
    assert screenshot(page, "#game-frame", out, "returned") == live_pixel
    assert not game.is_detached() and live_state(game) == frozen
    # While playing, both selection surfaces must freeze on the current sample.
    loc("#timeline-rate").select_option("0.25")
    for surface, name in [("viewport", "alpha"), ("hierarchy", "delta")]:
        loc("#timeline-seek").evaluate(
            "(el,ms)=>{el.value=ms;el.dispatchEvent(new Event('input'))}", target["ms"]
        )
        expect(loc("#timeline-screen")).to_have_attribute("data-rendered", str(target["serial"]))
        loc("#timeline-play").click()
        expect(loc("#timeline-play")).to_have_attribute("aria-label", "暂停回放")
        expect(loc("#pick-button")).to_have_attribute("aria-pressed", "true")
        if surface == "viewport":
            point(page, "#timeline-image", name)
        else:
            tree_item(page, name).click()
        expect(loc("#timeline-play")).to_have_attribute("aria-label", "回放")
        selected(page, name)
        expect(loc("#history-name")).to_have_text("button#" + name)
    loc("#timeline-live").click()
    selected(page, "delta")
    assert live_state(game) == frozen
    # Trigger a pick in the same task as the seek, before the draw message.
    page.evaluate("""ms=>{
        const el=document.querySelector('#timeline-seek');
        el.value=ms;
        el.dispatchEvent(new Event('input'));
        const image=document.querySelector('#timeline-image');
        const r=image.getBoundingClientRect();
        image.dispatchEvent(new MouseEvent('click', {bubbles:true,
            clientX:r.x+r.width*.75, clientY:r.y+r.height*.25}));
    }""", target["ms"])
    selected(page, "bravo")
    expect(loc("#history-name")).to_have_text("button#bravo")
    loc("#timeline-live").click()
    selected(page, "delta")
    assert live_state(game) == frozen
    assert not errors, errors
    return {
        "workbenchSha256": digest,
        "frame": target,
        "liveSelection": live_id,
        "removedNode": historical_id,
        "annotations": len(notes),
        "historyEdits": edits,
        "historicalTargets": [[n["name"] for n in r.get("targets", [r["target"]])] for r in notes],
        "sameLocationRgb": {"live": live_pixel, "history": history_pixel},
        "shiftRange": True,
        "ctrlToggle": True,
        "search": True,
        "freezeAndSelectDuringPlayback": ["viewport", "hierarchy"],
        "clickBeforeDrawComplete": True,
        "handShortcutAfterBrush": ["paused", "history"],
        "liveUnchanged": True,
        "pageErrors": errors,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(exist_ok=True, parents=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            page = browser.new_page(offline=True, viewport={"width": 1440, "height": 980})
            result = verify(page, args.out)
            if args.out:
                (args.out / "verification.json").write_text(
                    json.dumps(result, indent=2) + "\n", encoding="utf-8"
                )
            print(json.dumps(result))
        finally:
            browser.close()

"""Real RV repairs, then edit inactive sprites, changed icons and destroyed FX on earlier frames."""

import argparse
import hashlib
import io
import json
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame, read_export
from verify_cocos_replay import RV, hold, walk
from verify_editable_replay import gesture, pixels, wait_draw
from verify_timeline_rv_merge import CLOCK, FLOW, MONITOR, control, point, sample
from verify_world_camera import difference

TRAIL = "Camper repair feedback/原料飞行拖尾"
ICON = "Board/Grid/Slot11/Icon"
UPGRADED = "Board/Grid/Slot13/Icon"
BAG = "Board/Dispense/Icon"
CELL = "Board/Grid/Slot6"
COIN = "FX/MergeCoin-1-0"
COACH = "SharedCoachwork"

# Observe the normal public replies. Neither the game nor the packaged
# workbench runtime is rewritten or supplied with a compatibility override.
OBSERVE = """() => {
  window.rvShows = {};
  addEventListener('message', ({source, data}) => {
    if (source !== document.querySelector('#game-frame')?.contentWindow || data?.type !== 'stateView') return;
    const d = data.payload;
    if (d.method) rvShows[d.serial] = {
      method:d.method, editable:d.editable, projected:d.projected,
      partialCount:d.partialCount, replicaCount:d.replicaCount, picture:!!d.picture
    };
  });
}"""

SCENE = """() => {
  const nodes = [cc.director.getScene()];
  const watched = {}, ids = [];
  for (const n of nodes) {
    // Entering the timeline suspends and later recreates the editor camera.
    if (n.name === '审阅台编辑器相机') continue;
    ids.push(n.uuid);
    nodes.push(...n.children);
    if (!['SharedCoachwork','Board','GuidePage','CampBag','WorkshopBackdrop','Player','Slot6'].includes(n.name) &&
        !(n.name === 'Icon' && ['Slot11','Slot13','Dispense'].includes(n.parent?.name))) continue;
    watched[n.name === 'Icon' ? n.parent.name : n.name] = {
      id:n.uuid, local:n.active, visible:n.activeInHierarchy, position:n.position,
      rotation:n.rotation, scale:n.scale, sprite:n.getComponent('cc.Sprite')?.spriteFrame?.uuid,
      models:n.components.filter(c=>c.model).map(c=>c.model.enabled)
    };
  }
  // A stale parent left in this queue crashes the next Director tick even
  // though all of the editor's temporary nodes have left the visible tree.
  const T = cc.UITransform || cc.js.getClassByName('cc.UITransform');
  const pendingOrder = Array.from(T.priorityChangeNodeMap || [], ([key,n])=>[key,n.uuid,n.isValid]);
  return {watched, ids, pendingOrder};
}"""


def play_route(page, game, report):
    page.goto(WORKBENCH.as_uri())
    page.evaluate(MONITOR)
    page.evaluate(OBSERVE)
    loc = page.locator
    loc("#file-input").set_input_files(game)
    expect(loc("#world-toggle")).to_be_enabled(timeout=65000)
    frame = live_frame(page)
    box = loc("#game-frame").bounding_box()
    marks = report["marks"] = {}

    def wait(condition):
        frame.wait_for_function("()=>{const a=" + FLOW + ";return " + condition + "}", polling=35)

    def mark(name):
        state = frame.evaluate(RV)
        marks[name] = {**page.evaluate("samples.at(-1)"), **state}
        print(name, marks[name]["serial"], state["screen"], state["coins"], state["energy"], flush=True)
        return state

    def go(target):
        contact = frame.evaluate(
            """target => {
                const a = """
            + FLOW
            + """, c = a.player.sceneCamera;
                const p = c.worldToScreen(a.markers[target][0].worldPosition);
                return {x:p.x/c.camera.width, y:1-p.y/c.camera.height};
            }""",
            target,
        )
        page.mouse.dblclick(*point(box, contact), delay=45)

    def click(path):
        page.mouse.click(*point(box, control(frame, path)))

    def merge(left, right):
        def pos(slot):
            return point(box, control(frame, f"Board/Grid/Slot{slot}/Icon"))

        coins = frame.evaluate(RV)["coins"]
        with hold(page, *pos(left), *pos(right), 6, False):
            pass
        wait(f"a.coins === {coins + 1} && !a.ui.settling")
        page.wait_for_timeout(300)

    wait("a?.screen==='camp'")
    sample(page)
    mark("camp")
    go("pickups")
    wait("a.collected[0]")
    page.wait_for_timeout(450)
    mark("carry")
    go("stations")
    wait("a.screen==='board' && a.tireDelivered")
    wait("a.ui.node.getChildByPath('GuidePage').activeInHierarchy")
    mark("intro")
    wait(
        "!a.ui.node.getChildByPath('GuidePage').activeInHierarchy && "
        "a.ui.node.getChildByPath('Board').activeInHierarchy && a.ui.modal.fraction===1 && !a.ui.flights.size"
    )
    sample(page)
    report["boardNodes"] = frame.evaluate(SCENE)["watched"]
    report["contacts"] = {
        path: control(frame, path)
        for path in (
            "Board",
            BAG,
            CELL,
            ICON,
            UPGRADED,
            "Board/Close",
            "Board/Grid/Slot23/Icon",
            "Board/Grid/Slot18/Icon",
        )
    }
    board = mark("board")
    assert board["slots"][11] == board["slots"][13] == 0
    merge(11, 13)
    mark("firstMerge")
    for _ in range(3):
        click("Board/Dispense")
        page.wait_for_timeout(440)
    wait("!a.ui.flights.size")
    # Dispense randomly chooses free cells. Use the two actual repair parts.
    parts = [i for i, level in enumerate(frame.evaluate(RV)["slots"]) if level == 0]
    assert len(parts) == 2, parts
    merge(*parts)
    merge(parts[1], 13)
    merged = mark("merged")
    assert (merged["coins"], merged["energy"], merged["slots"][13]) == (3, 47, 2), merged
    click("Board/Grid/Slot13/Icon")
    wait("a.screen==='repairing'")
    mark("delivery")
    wait("a.screen==='camp' && a.stage===1 && !a.installing")
    end = mark("repaired")
    assert (end["coins"], end["energy"], end["slots"][13]) == (3, 57, -1), end
    page.wait_for_timeout(1000)
    loc("#pause-button").click()
    page.wait_for_function("samples.at(-1)?.stop")
    expect(loc("#world-overlay")).to_be_visible()
    mark("pause")
    return frame


def seek(page, row):
    loc = page.locator
    serial = str(row["serial"])
    screen = loc("#timeline-screen")
    if screen.get_attribute("data-rendered") != serial:
        page.evaluate("ms => seekRV(ms)", row["ms"])
    expect(screen).to_have_attribute("data-rendered", serial)
    expect(loc("#tree-list")).to_have_attribute("aria-busy", "false")
    expect(loc("#timeline-image")).to_have_attribute("data-serial", serial)
    loc("#tree-search").fill("")
    count = int(loc("#node-count").inner_text().split()[0])
    return {
        "serial": row["serial"],
        "ms": row["ms"],
        "nodes": count,
        **page.evaluate("n=>rvShows[n]", serial),
    }


def find_trail(page, report):
    marks = report["marks"]
    start, end = marks["delivery"]["ms"], marks["repaired"]["ms"]
    candidates = report["repairFrames"] = []
    for row in page.evaluate("samples"):
        if not start < row["ms"] < end:
            continue
        frame = seek(page, row)
        page.locator("#tree-search").fill("原料飞行拖尾")
        frame["hasTrail"] = bool(page.locator(f'.tree-item[title$="/{TRAIL}"]').count())
        candidates.append(frame)
    # Sampling density and particle counts vary. The destroyed trail is the
    # regression fingerprint. The approximate row count only ranks matches.
    matches = [row for row in candidates if row["hasTrail"] and row["picture"]]
    assert matches, candidates
    return min(matches, key=lambda row: abs(row["nodes"] - 704))


def select(page, path):
    loc = page.locator
    name = path.split("/")[-1]
    loc("#tree-search").fill(name)
    item = loc(f'#tree-list .tree-item[title$="/{path}"]').first
    item.click()
    expect(loc("#history-name")).to_have_text(name)
    expect(loc("#history-path")).to_have_text(item.get_attribute("title"))
    return item.get_attribute("data-node-id")


def records(page):
    data = read_export(page)
    session = next(s for s in data["sessions"] if s["id"] == data["activeSessionId"])
    return session["records"]


def check_reconstructed(page, row, path, out, name, report):
    loc = page.locator
    show = report[name] = seek(page, row)
    baseline = pixels(page, out, name + "-original")
    node_id = select(page, path)
    show["reconstructed"] = {"id": node_id, "path": loc("#history-path").inner_text()}
    expect(loc("#history-edit-label")).to_have_text("单帧编辑")
    expect(loc("button[data-tool=move]")).to_be_enabled()
    page.screenshot(path=out / (name + "-annotation.png"))
    loc("#history-save").click()
    note = next(r for r in reversed(records(page)) if r["kind"] == "annotation")
    assert note["recordedFrame"] == row["serial"] == note["target"]["history"]["recordedFrame"]
    assert note["target"]["id"] == node_id and note["target"]["path"].endswith("/" + path)
    show["reconstructed"]["note"] = note["id"]
    if path == ICON:
        assert node_id == report["contacts"][ICON]["id"] and not report["liveNodes"]["Slot11"]["visible"]
        assert report["boardNodes"]["Slot13"]["sprite"] != report["liveNodes"]["Slot13"]["sprite"]
        for key in ("Board", "Slot6", "Slot11", "Slot13", "Dispense"):
            before, after = report["boardNodes"][key], report["liveNodes"][key]
            assert before["id"] == after["id"] and before["visible"] and not after["visible"], key
    else:
        assert node_id not in report["liveIds"]
    show["editableId"] = select(page, COACH)
    show["mode"] = loc("#history-edit-label").inner_text()
    print(name, show, flush=True)
    page.screenshot(path=out / (name + "-coach.png"))
    assert show["mode"] == "单帧编辑", show
    assert show["editableId"] == report["liveNodes"][COACH]["id"]
    assert show["method"] == "cocos" and show["editable"] and show["replicaCount"] > 0, show
    if show["partialCount"]:
        expect(loc("#timeline-screen")).to_have_attribute("data-partial-count", str(show["partialCount"]))
        expect(loc("#history-compatibility")).to_contain_text(str(show["partialCount"]))
    expect(loc(".history-box")).to_have_attribute("data-node-id", show["editableId"])
    return baseline


def pick_coach(page, out, report):
    node_id = report["repair"]["editableId"]
    # The paused engine can suggest a visible point, but only a successful
    # pointer selection and the resulting exported ID count as a hit.
    points = live_frame(page).evaluate(
        """id => {
            const guesses = [[.76,.26],[.64,.31],[.81,.28],[.53,.25],[.70,.34],[.45,.22],[.59,.30]];
            const direct = guesses.filter(([x,y]) => reviewCocos.pick(x*innerWidth,y*innerHeight) === id);
            return [...direct, ...guesses.filter(p=>!direct.includes(p))];
        }""",
        node_id,
    )
    tried = report["screenHits"] = []
    pick_screen(page, COACH, node_id, points, tried)
    page.screenshot(path=out / "screen-coach.png")


def pick_screen(page, target, node_id, points, tried):
    """Only a real pointer hit counts. A tree query can't substitute for it."""
    loc = page.locator
    loc("#pick-button").click()
    screen = loc("#timeline-image")
    box = screen.bounding_box()
    for x, y in points:
        if loc("#history-values").is_visible():
            loc("#clear-selection").click()
        expect(loc("#history-values")).to_be_hidden()
        screen.click(position={"x": x * box["width"], "y": y * box["height"]})
        page.wait_for_function("""() => !document.querySelector('#history-values').hidden ||
            /没有识别|失败/.test(document.querySelector('#history-status').textContent)""")
        layers = []
        tried.append({"x": x, "y": y, "layers": layers})
        for _ in range(32):
            if loc("#history-values").is_hidden():
                break
            path = loc("#history-path").inner_text()
            if path in layers:
                break
            layers.append(path)
            if path.endswith("/" + target):
                expect(loc(".history-box")).to_have_attribute("data-node-id", node_id)
                print("screen hit", target, x, y, len(layers), node_id, flush=True)
                return
            if loc("#history-next").is_hidden():
                break
            loc("#history-next").click()
    raise AssertionError(tried)


def check_gestures(page, out, report, original):
    loc = page.locator
    fields = loc("#history-fields").inner_text()
    deltas = report["deltas"] = {}
    eye = loc("#tree-list .primary-selection .tree-visibility")
    last = original
    for key, tool, dx, dy in (("w", "move", -32, 0), ("e", "rotate", 0, 0), ("r", "scale", -24, 9)):
        page.keyboard.press(key)
        expect(loc(f'button[data-tool="{tool}"]')).to_have_attribute("aria-pressed", "true")

        def during(tool=tool, last=last):
            expect(loc("#timeline-screen[data-edited]")).to_have_count(1)
            deltas[tool + "-drag"] = difference(last, pixels(page, out, tool + "-drag"))
            assert deltas[tool + "-drag"] > 0.1, deltas

        gesture(page, tool, dx, dy, during)
        current = pixels(page, out, tool)
        deltas[tool] = difference(last, current)
        assert deltas[tool] > 0.1, deltas
        expect(loc("#history-edit-label")).to_have_text("修改预览")
        expect(loc("#history-fields")).to_have_text(fields, use_inner_text=True)
        last = current
    eye.click()
    hidden = pixels(page, out, "hidden")
    expect(loc(".history-box")).to_have_count(0)
    deltas["hide"] = difference(last, hidden)
    assert deltas["hide"] > 0.1, deltas
    eye.click()
    assert difference(last, pixels(page, out, "shown")) < 0.1
    loc("#history-compare").click()
    deltas["original"] = difference(original, pixels(page, out, "compare"))
    assert deltas["original"] < 0.1, deltas
    loc("#history-compare").click()
    assert difference(last, pixels(page, out, "compare-edited")) < 0.1
    loc("#history-undo").click()
    assert difference(hidden, pixels(page, out, "undo")) < 0.1
    row = report["repair"]
    edits = [r for r in records(page) if r.get("recordedFrame") == row["serial"] and r.get("historyAction")]
    assert [r["historyAction"] for r in edits] == ["transform"] * 3 + ["visibility"] * 2 + ["undo"]
    assert all(r["target"]["id"] == row["editableId"] for r in edits)
    history = report["screenTarget"] = edits[0]["target"]["history"]
    assert history["source"] != "hierarchy" and history["point"] and history["recordedFrame"] == row["serial"]
    for item, field in zip(edits, ("position", "rotation", "scale")):
        assert item["before"][field] != item["after"][field]
    assert [item["after"]["localVisible"] for item in edits[3:]] == [False, True, False]
    assert edits[-1]["undoOf"] == edits[-2]["id"]
    report["exportedEdits"] = [{k: item[k] for k in ("historyAction", "before", "after")} for item in edits]


def crop_delta(before, after, contact, shift=0, radius=11):
    """Compare only game pixels around a recorded control, optionally after a parent move."""

    def crop(data, dx):
        with Image.open(io.BytesIO(data)) as image:
            x = round(image.width * contact["x"] + dx)
            y = round(image.height * contact["y"])
            return image.convert("RGB").crop((x - radius, y - radius, x + radius, y + radius))

    channels = ImageStat.Stat(ImageChops.difference(crop(before, 0), crop(after, shift))).mean
    return round(sum(channels) / len(channels), 3)


def check_neighbors(report, before, after, result, shift=0):
    # A box moving over an empty preview cannot pass. These controls are
    # independent of the moved item and all were disabled in the live game.
    controls = ("Board/Close", "Board/Grid/Slot23/Icon", "Board/Grid/Slot18/Icon")
    result["peers"] = {key: crop_delta(before, after, report["contacts"][key], shift) for key in controls}
    assert max(result["peers"].values()) < 14, result


def center(page):
    screen = page.locator("#timeline-image").bounding_box()
    box = page.locator(".history-box").bounding_box()
    return {
        "x": (box["x"] + box["width"] / 2 - screen["x"]) / screen["width"],
        "y": (box["y"] + box["height"] / 2 - screen["y"]) / screen["height"],
    }


def check_ui(page, out, report, path, name, tool, dx, original, serial):
    loc = page.locator
    result = report["uiEdits"][name] = {"path": path, "tool": tool}
    if path in (BAG, ICON, UPGRADED):
        contact = report["contacts"][path]
        node_id = contact["id"]
        points = [
            (contact["x"] + x, contact["y"] + y) for x, y in ((0, 0), (0.02, 0), (-0.02, 0), (0, -0.012))
        ]
        pick_screen(page, path, node_id, points, result.setdefault("hits", []))
    else:
        node_id = select(page, path)
        if path == COIN:
            assert node_id not in report["liveIds"], node_id
        else:
            assert node_id == report["contacts"][path]["id"]
    result["id"] = node_id
    expect(loc("#history-edit-label")).to_have_text("单帧编辑")
    expect(loc(".history-box")).to_have_attribute("data-node-id", node_id)
    start = result["start"] = center(page)
    page.screenshot(path=out / (name + "-selected.png"))

    def during():
        expect(loc("#timeline-screen[data-edited]")).to_have_count(1)
        dragged = pixels(page, out, name + "-drag")
        result["dragDelta"] = crop_delta(original, dragged, start, radius=6 if path == COIN else 14)
        assert result["dragDelta"] > 2, result

    gesture(page, tool, dx, 0, during)
    expect(loc("#history-edit-label")).to_have_text("修改预览")
    changed = pixels(page, out, name + "-edited")
    result["delta"] = crop_delta(original, changed, start, radius=6 if path == COIN else 14)
    assert result["delta"] > 2, result
    end = result["end"] = center(page)
    if tool == "move" and path != "Board":
        displacement = (end["x"] - start["x"]) * loc("#timeline-image").bounding_box()["width"]
        assert abs(displacement - dx) < 2, result
    # The board spans the viewport. Its clipped bounds cannot measure the
    # gesture, so measure three widely separated child patches after translation.
    check_neighbors(report, original, changed, result, dx if path == "Board" else 0)
    if path == CELL:
        result["childDelta"] = crop_delta(original, changed, report["contacts"][CELL], dx)
        assert result["childDelta"] < 15, result
    if path == ICON:
        # Re-pick after displacement in the rebuilt UI, not on the original PNG.
        pick_screen(page, path, node_id, [(end["x"], end["y"])], result.setdefault("editedHits", []))
        expect(loc("#history-edit-label")).to_have_text("修改预览")
    edited = next(r for r in reversed(records(page)) if r.get("historyAction") == "transform")
    field = {"move": "position", "rotate": "rotation", "scale": "scale"}[tool]
    assert edited["recordedFrame"] == serial and edited["target"]["id"] == node_id
    assert edited["before"][field] != edited["after"][field]
    result["export"] = {k: edited[k] for k in ("id", "before", "after")}
    if "hits" in result:
        assert edited["target"]["history"]["source"] != "hierarchy"
    loc("#history-undo").click()
    result["undoDelta"] = difference(original, pixels(page, out, name + "-undo"))
    assert result["undoDelta"] < 0.1, result
    print(name, result, flush=True)


def check_board(page, out, report, before):
    loc = page.locator
    board = report["board"]
    # The coach is behind the board. Editing it must keep the inactive UI
    # and the recorded (pre-upgrade) sprite in front of it.
    gesture(page, "move", -26, 0)
    expect(loc("#history-edit-label")).to_have_text("修改预览")
    moved = pixels(page, out, "board-moved")
    assert difference(before, moved) > 0.1
    check_neighbors(report, before, moved, board)
    board["originalIconDelta"] = crop_delta(before, moved, report["contacts"][UPGRADED])
    assert board["originalIconDelta"] < 14, board
    loc("#history-compare").click()
    report["deltas"]["boardOriginal"] = difference(before, pixels(page, out, "board-compare"))
    assert report["deltas"]["boardOriginal"] < 0.1
    loc("#history-compare").click()
    assert difference(moved, pixels(page, out, "board-reapplied")) < 0.1
    loc("#history-undo").click()
    assert difference(before, pixels(page, out, "board-restored")) < 0.1
    report["uiEdits"] = {}
    for path, name, tool, dx in [
        ("Board", "panel", "move", 14),
        (CELL, "cell", "move", -22),
        (BAG, "backpack", "scale", -35),
        (UPGRADED, "changed-sprite", "rotate", 0),
        (ICON, "inactive-icon", "move", -31),
    ]:
        check_ui(page, out, report, path, name, tool, dx, before, board["serial"])
    # Both selected objects now accept changes. Check exported membership
    # instead of accepting a silent fallback to editing only the surviving car.
    loc("#tree-search").fill(COACH)
    loc(f'#tree-list .tree-item[title$="/{COACH}"]').click(modifiers=["Control"])
    expect(loc(".history-box")).to_have_count(2)
    gesture(page, "move", -26, 0)
    expect(loc("#history-edit-label")).to_have_text("修改预览")
    assert difference(before, pixels(page, out, "mixed-moved")) > 0.1
    edited = next(r for r in reversed(records(page)) if r.get("historyAction") == "transform")
    assert edited["recordedFrame"] == board["serial"]
    board["mixedEditedIds"] = [change["target"]["id"] for change in edited["changes"]]
    assert set(board["mixedEditedIds"]) == {board["editableId"], report["contacts"][ICON]["id"]}


def check_destroyed_coin(page, out, report):
    # Use the first merge's in-flight reward. Unlike the nearly faded last
    # trail sparks, the gold sprite has enough coverage for a pixel assertion.
    marks = report["marks"]
    first = marks["firstMerge"]["ms"]
    candidates = [r for r in page.evaluate("samples") if marks["board"]["ms"] < r["ms"] < first + 350]
    for sample_row in sorted(candidates, key=lambda r: abs(r["ms"] - first)):
        row = seek(page, sample_row)
        page.locator("#tree-search").fill(COIN.split("/")[-1])
        if row["picture"] and page.locator(f'.tree-item[title$="/{COIN}"]').count():
            report["coinFrame"] = row
            original = pixels(page, out, "coin-original")
            check_ui(page, out, report, COIN, "destroyed-coin", "move", -32, original, row["serial"])
            return
    raise AssertionError("No first-merge reward coin in the recorded frames")


def verify(page, game, out, report):
    report["step"] = "play"
    frame = play_route(page, game, report)
    loc = page.locator
    live = pixels(page, out, "paused", live=True)
    frozen = frame.evaluate(RV)
    clock = report["clock"] = frame.evaluate(CLOCK)
    scene = frame.evaluate(SCENE)
    report["liveNodes"] = scene["watched"]
    report["liveIds"] = scene["ids"]
    report["step"] = "seek"
    trail = find_trail(page, report)
    original = check_reconstructed(page, trail, TRAIL, out, "repair", report)
    pick_coach(page, out, report)
    report["step"] = "coach"
    check_gestures(page, out, report, original)
    assert frame.evaluate(CLOCK) == clock
    board = report["marks"]["board"]
    before = check_reconstructed(page, board, ICON, out, "board", report)
    report["step"] = "board"
    check_board(page, out, report, before)
    report["step"] = "coin"
    check_destroyed_coin(page, out, report)
    seek(page, trail)
    report["deltas"]["revisited"] = difference(original, pixels(page, out, "revisited"))
    assert report["deltas"]["revisited"] < 0.1
    assert select(page, COACH) == report["repair"]["editableId"]
    expect(loc("#history-edit-label")).to_have_text("单帧编辑")
    # Leave with a change still applied to exercise full scene rollback.
    gesture(page, "move", -26, 0)
    wait_draw(page)
    report["step"] = "return"
    loc("#timeline-live").click()
    expect(loc("#timeline-screen")).to_be_hidden()
    expect(loc("#world-overlay")).to_be_visible()
    report["deltas"]["returned"] = difference(live, pixels(page, out, "returned", live=True))
    assert report["deltas"]["returned"] < 0.2, report["deltas"]
    assert not frame.is_detached() and live_frame(page) == frame
    report["returnedClock"] = frame.evaluate(CLOCK)
    report["returnedState"] = frame.evaluate(RV)
    assert report["returnedClock"] == clock and report["returnedState"] == frozen
    returned = frame.evaluate(SCENE)
    report["returnedNodes"] = returned["watched"]
    assert report["returnedNodes"] == report["liveNodes"]
    report["nodeCounts"] = [len(scene["ids"]), len(returned["ids"])]
    assert returned["ids"] == scene["ids"], "Game hierarchy changed or a temporary replica leaked"
    report["pendingOrder"] = [scene["pendingOrder"], returned["pendingOrder"]]
    assert not page.evaluate("replayCalls"), "Unexpected independent replay"
    report["step"] = "resume"
    loc("#pause-button").click()
    frame.wait_for_function("!cc.director.isPaused()", polling=30)
    walk(page, 1, False)
    resumed = report["resumed"] = frame.evaluate(RV)
    assert resumed["position"] != frozen["position"] and resumed["stage"] == 1
    assert not report["errors"], report["errors"]
    assert scene["pendingOrder"] == returned["pendingOrder"], "Pending UI sort queue leaked history objects"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--game", type=Path, required=True, help="Daytime Cocos RV HTML")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    report = {
        "game": args.game.name,
        "gameSha256": hashlib.sha256(args.game.read_bytes()).hexdigest(),
        "workbenchSha256": hashlib.sha256(WORKBENCH.read_bytes()).hexdigest(),
        "errors": [],
        "passed": False,
    }
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        report["browser"] = browser.version
        page = browser.new_page(viewport={"width": 1912, "height": 962}, offline=True)
        page.set_default_timeout(20000)

        def error(exc):
            if not report["errors"]:
                report["firstError"] = {"step": report.get("step"), "stack": exc.stack}
                print(report["firstError"], flush=True)
            report["errors"].append(str(exc))

        page.on("pageerror", error)
        try:
            verify(page, args.game.resolve(), args.out, report)
            assert report["workbenchSha256"] == hashlib.sha256(WORKBENCH.read_bytes()).hexdigest()
            report["passed"] = True
            print(report["deltas"], flush=True)
        except Exception as exc:
            report["failure"] = str(exc)
            page.screenshot(path=args.out / "error.png")
            raise
        finally:
            report.pop("liveIds", None)
            (args.out / "report.json").write_text(
                json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8"
            )
            browser.close()


if __name__ == "__main__":
    main()

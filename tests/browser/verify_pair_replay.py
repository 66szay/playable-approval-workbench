"""Offline regression for both pair-order boards and their removed pieces."""

import argparse
import hashlib
import io
import json
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame
from verify_editable_replay import gesture, wait_draw
from verify_state_2d import OBSERVE

# Each move is a tap (None) or a drag to a cell, which may be empty.
OPENINGS = {
    14: [(4, None), (12, 8), (4, 5), (0, None), (10, None), (13, None), (3, None)],
    16: [
        (5, 6),
        (4, None),
        (12, 8),
        (0, None),
        (1, None),
        (10, None),
        (13, None),
        (3, None),
    ],
}

OBSERVE_PAIR = """() => {
  window.pairIndices = {};
  window.pairShows = {};
  addEventListener('message', ({source, data}) => {
    if (source !== document.querySelector('#game-frame')?.contentWindow) return;
    const p = data?.payload;
    if (data?.type === 'recordedFrame' && p.stop && p.objectData)
      pairIndices[p.serial] = JSON.parse(p.objectData).nodes;
    if (data?.type === 'stateView' && p.method)
      pairShows[p.serial] = {
        method:p.method, picture:!!p.picture, editable:p.editable,
        editableIds:p.editableIds, unindexed:p.unindexed
      };
  });
}"""

BOARD = """() => {
  const rect = el => {
    const {left, top, width, height} = el.getBoundingClientRect();
    return [left/innerWidth, top/innerHeight, width/innerWidth, height/innerHeight];
  };
  return {
    step:document.querySelector('.stage').dataset.step,
    energy:document.querySelector('#hud-energy')?.textContent,
    coins:document.querySelector('#hud-coins')?.textContent,
    customers:[...document.querySelectorAll('.customer-spine')].map(el=>({
      state:el.parentElement.dataset.orderState, pixels:el.toDataURL(),
      box:rect(el),pose:getComputedStyle(el).transform
    })),
    board:rect(document.querySelector('#tiles')),
    pieces:[...document.querySelectorAll('#tiles button.piece')].map(n=>({
      index:n.dataset.index, id:n.dataset.id, name:n.getAttribute('aria-label'), box:rect(n)
    }))
  };
}"""


def screenshot(page, out, name, live=False):
    wait_draw(page)
    box = page.locator("#game-frame" if live else "#timeline-image").bounding_box()
    raw = page.screenshot(
        path=out / f"{name}.png",
        clip=box,
        style="""#history-highlights,.rv-gizmo,.pick-preview,#selection-box,.selection-peer,
                 #object-note-button,#viewport-handles {visibility:hidden!important;transition:none!important}""",
    )
    return Image.open(io.BytesIO(raw)).convert("RGB")


def diff(a, b, rect=(0, 0, 1, 1)):
    assert a.size == b.size, (a.size, b.size)
    x, y, w, h = rect
    box = (
        round(x * a.width),
        round(y * a.height),
        round((x + w) * a.width),
        round((y + h) * a.height),
    )
    d = ImageChops.difference(a.crop(box), b.crop(box))
    r, g, b = d.split()
    histogram = ImageChops.lighter(ImageChops.lighter(r, g), b).histogram()
    return {
        "meanAbs": round(sum(ImageStat.Stat(d).mean) / 3, 4),
        "changed": sum(histogram[1:]),
        "over16": sum(histogram[17:]),
        "pixels": d.width * d.height,
    }


def run(page, game, out, report, stage):
    loc = page.locator
    failures = report["failures"] = []
    page.on("pageerror", lambda e: failures.append(str(e)))
    page.goto(WORKBENCH.as_uri())
    assert hashlib.sha256(WORKBENCH.read_bytes()).hexdigest() == report["workbench"]
    page.evaluate(OBSERVE)
    page.evaluate(OBSERVE_PAIR)
    loc("#file-input").set_input_files(game.resolve())
    expect(loc("#timeline-prev")).to_be_enabled(timeout=30000)
    frame = live_frame(page)
    frame.wait_for_function("""[14,16].includes(document.querySelectorAll('#tiles .piece').length) &&
        document.querySelector('.stage')?.dataset.step==='1' &&
        document.querySelector('#board')?.dataset.phase==='idle'""")
    cells = frame.locator("#tiles .piece").evaluate_all(
        "els=>els.map(el=>+el.dataset.index)"
    )
    count = report["openingCount"] = len(cells)
    moves = OPENINGS[count]
    vacant = {5, 6} if count == 14 else set()
    assert set(cells) == set(range(16)) - vacant, cells

    def pause():
        # Let the tutorial spotlight and the previous turn's receipt finish.
        page.wait_for_timeout(850)
        prior = page.evaluate("samples.at(-1)?.serial||0")
        loc("#pause-button").click()
        expect(loc("#pause-label")).to_have_text("继续")
        page.wait_for_function(
            "n=>samples.at(-1).stop && samples.at(-1).serial>n", arg=prior
        )
        return page.evaluate("samples.at(-1)")

    def center(index):
        piece = frame.locator(f'#tiles .piece[data-index="{index}"]')
        if index in vacant and not piece.count():
            # The winter opening slides the scissors into a vacant cell.
            board = frame.locator("#tiles").bounding_box()
            return (
                board["x"] + (index % 4 + 0.5) * board["width"] / 4,
                board["y"] + (index // 4 + 0.5) * board["height"] / 4,
            )
        b = piece.bounding_box()
        return b["x"] + b["width"] / 2, b["y"] + b["height"] / 2

    def pair(start, end, remaining):
        if end is None:
            page.mouse.click(*center(start))
        else:
            page.mouse.move(*center(start))
            page.mouse.down()
            page.mouse.move(*center(end), steps=8)
            page.mouse.up()
        frame.wait_for_function(
            """n=>document.querySelectorAll('#tiles .piece').length===n &&
            !document.querySelector('#board').inert && document.querySelector('#board').dataset.phase==='idle'""",
            arg=remaining,
        )

    if stage != "board":
        report["opening"] = {}
        audit(
            page,
            frame,
            pause,
            pair,
            out / "opening",
            report["opening"],
            failures,
            count,
            moves[0],
        )
    else:
        pair(*moves[0], count - 2)
    if stage != "opening":
        for turn, move in enumerate(moves[1:], start=2):
            remaining = count - 2 * turn
            pair(*move, remaining or 80)
        assert frame.locator(".sheet").get_attribute("data-level") == "2"
        report["board"] = {}
        audit(
            page,
            frame,
            pause,
            pair,
            out / "board",
            report["board"],
            failures,
            80,
            (5, 13),
        )
    assert not failures, failures


def audit(page, frame, pause, pair, out, report, failures, count, move):
    out.mkdir(exist_ok=True, parents=True)
    loc = page.locator
    first = report["first"] = pause()
    opening = frame.evaluate(BOARD)
    large = count == 80
    assert len(opening["pieces"]) == count
    start, end = move
    target = start if end is None else end
    tile = report["target"] = next(
        n for n in opening["pieces"] if n["index"] == str(target)
    )
    early = screenshot(page, out, "01-paused", True)
    loc("#pause-button").click()
    expect(loc("#pause-label")).to_have_text("暂停")
    # Remove a pair through a real gesture. The earlier selection must still
    # work when neither of the two buttons belongs to the live DOM.
    pair(start, end, count - 2)
    last = report["last"] = pause()
    # Verify the actual frozen portrait buffers and transforms as well as
    # the browser composition. A delivery animation may be mid-flight.
    frame.wait_for_function("document.getAnimations().every(a=>!a.pending)")
    live = frame.evaluate(BOARD)
    assert last["serial"] > first["serial"] and tile["id"] not in [
        n["id"] for n in live["pieces"]
    ]
    frozen = frame.evaluate("performance.now()")
    current = screenshot(page, out, "02-after-merge", True)
    loc("#timeline-seek").evaluate(
        """(e,ms)=>{e.value=ms;e.dispatchEvent(new Event('input'))}""", first["ms"]
    )
    expect(loc("#timeline-screen")).to_have_attribute(
        "data-rendered", str(first["serial"])
    )
    expect(loc("#timeline-image")).to_have_attribute(
        "data-serial", str(first["serial"])
    )
    expect(loc("#tree-list")).to_have_attribute("aria-busy", "false")
    shown = report["presentation"] = page.evaluate("id=>pairShows[id]", first["serial"])
    rows = page.evaluate("id=>pairIndices[id] || []", first["serial"])
    report["indexCount"] = len(rows)
    pieces = [n for n in rows if n.get("parentId") == "tiles"]
    report["piecesIndexed"] = len(pieces)
    if len(pieces) != count:
        failures.append(f"expected {count} pieces, indexed {len(pieces)}")
    original = screenshot(page, out, "03-replay")
    report["size"] = early.size
    report["pixels"] = deltas = {}
    # Check the body behind the stage and the highlighted tutorial piece.
    for key, rect, limit in [
        ("frame", (0, 0, 1, 1), 4.0),
        (
            "background",
            (0.018, 0.29, 0.030, 0.53) if large else (0.12, 0.79, 0.76, 0.062),
            2.0,
        ),
        ("board", opening["board"], 5.0),
        ("target" if large else "spotlight", tile["box"], 10.0),
    ]:
        deltas[key] = diff(early, original, rect)
        if deltas[key]["meanAbs"] > limit:
            failures.append(f"{count} pieces: {key} differs from the paused image")
    print(count, "pieces, indexed", len(pieces), "deltas", deltas, flush=True)
    x, y, w, h = tile["box"]
    surface = loc("#timeline-image").bounding_box()
    if len(pieces) == count:
        check_grid(page, opening, pieces, shown, surface, report, failures)
    page.mouse.click(
        surface["x"] + (x + w / 2) * surface["width"],
        surface["y"] + (y + h / 2) * surface["height"],
    )
    page.wait_for_function("""()=>!document.querySelector('#history-values').hidden ||
        /没有识别|失败/.test(document.querySelector('#history-status').innerText)""")
    selected = report["selection"] = {
        "name": loc("#history-name").inner_text(),
        "path": loc("#history-path").inner_text(),
        "mode": loc("#history-edit-label").inner_text(),
    }
    page.screenshot(path=out / "04-direct-pick.png")
    if loc(".history-box").count() == 1:
        selected["id"] = loc(".history-box").get_attribute("data-node-id")
    node = next((r for r in rows if str(r["id"]) == selected.get("id")), {})
    selected["parentId"] = node.get("parentId")
    print("direct pick", selected, flush=True)
    if (
        selected["parentId"] != "tiles"
        or selected.get("id") == "tiles"
        or selected["name"] != tile["name"]
    ):
        failures.append("direct click did not select a single child of tiles")
    if selected["mode"] != "单帧编辑":
        failures.append("piece is not editable")
    elif selected["parentId"] == "tiles":
        box = loc(".history-box")
        before = box.bounding_box()
        assert abs(before["width"] - w * surface["width"]) < 4, before
        gesture(page, "move", 26, 0)
        expect(loc("#history-edit-label")).to_have_text("修改预览")
        moved = screenshot(page, out, "05-moved")
        deltas["move"] = diff(original, moved)
        report["movedBy"] = round(box.bounding_box()["x"] - before["x"], 3)
        if abs(report["movedBy"] - 26) >= 3:
            failures.append(
                f"{count} pieces: unexpected handle offset {report['movedBy']}"
            )
        eye = loc("#tree-list .primary-selection .tree-visibility")
        eye.click()
        hidden = screenshot(page, out, "06-hidden")
        expect(box).to_have_count(0)
        deltas["hide"] = diff(moved, hidden)
        for key in ("move", "hide"):
            assert deltas[key]["over16"] > 100, deltas
        # Only the one piece and its shadow should change. Moving the full
        # layer or removing the backdrop would fail this check.
        deltas["unrelated"] = diff(original, hidden, (0.11, 0.585, 0.78, 0.13))
        if deltas["unrelated"]["meanAbs"] >= 0.5:
            failures.append(f"{count} pieces: unrelated pieces changed")
        loc("#history-compare").click()
        deltas["compare"] = diff(original, screenshot(page, out, "07-original"))
        loc("#history-compare").click()
        deltas["reapply"] = diff(hidden, screenshot(page, out, "08-reapply"))
        assert max(deltas[k]["meanAbs"] for k in ("compare", "reapply")) < 0.25, deltas
        if large:
            # The manifest's original group remains independently editable
            # even though the previous selection was one of its children.
            loc("#tree-search").fill("棋子层")
            layer = loc('#tree-list .tree-item[data-node-id="tiles"]')
            layer.click()
            expect(loc("#history-name")).to_have_text("棋子层")
            layer_eye = loc('#tree-list .tree-visibility[data-node-id="tiles"]')
            layer_eye.click()
            empty = screenshot(page, out, "08-layer-hidden")
            deltas["layer"] = diff(hidden, empty, opening["board"])
            assert deltas["layer"]["over16"] > 10000
            assert diff(hidden, empty, (0.05, 0.02, 0.9, 0.18))["meanAbs"] < 0.15
            layer_eye.click()
            restored = screenshot(page, out, "08-layer-shown")
            deltas["layerRestored"] = diff(hidden, restored)
            assert deltas["layerRestored"]["meanAbs"] < 0.25
    loc("#timeline-live").click()
    expect(loc("#timeline-screen")).to_be_hidden()
    frame.wait_for_function("!document.querySelector('[data-review-state]')")
    deltas["return"] = diff(current, screenshot(page, out, "09-returned", True))
    assert not frame.is_detached() and frame.evaluate(BOARD) == live
    assert frame.evaluate("performance.now()") == frozen
    report["liveUnchanged"] = {
        "energy": live["energy"],
        "coins": live["coins"],
        "customers": len(live["customers"]),
        "pieces": len(live["pieces"]),
    }
    assert deltas["return"]["meanAbs"] < 0.25, deltas
    report["returned"] = True
    loc("#pause-button").click()
    frame.wait_for_function("t=>performance.now()>t+50", arg=frozen)
    report["resumed"] = True


def check_grid(page, opening, rows, shown, surface, report, failures):
    by_name = {n["name"]: n for n in rows}
    editable = set(shown.get("editableIds") or [])
    mismatches = report["gridMismatches"] = []
    targets = opening["pieces"]
    picked = report["picks"] = {}
    # Use a coprime stride so the previous piece's object-note button does
    # not cover the next click. A successful tree lookup alone is insufficient.
    stride = 11 if len(targets) == 14 else 29
    for i in range(len(targets)):
        piece = targets[(i * stride) % len(targets)]
        node = by_name.get(piece["name"])
        x, y, w, h = piece["box"]
        page.mouse.click(
            surface["x"] + (x + w / 2) * surface["width"],
            surface["y"] + (y + h / 2) * surface["height"],
        )
        found, name, mode = page.evaluate(
            """()=>[document.querySelector('.history-box.primary-box')?.dataset.nodeId,
            document.querySelector('#history-name').innerText,
            document.querySelector('#history-edit-label').innerText]"""
        )
        if (
            not node
            or found != node["id"]
            or found not in editable
            or name != piece["name"]
            or mode != "单帧编辑"
        ):
            mismatches.append([piece["name"], found, node and node["id"], name, mode])
        else:
            picked[found] = name
    report["pickedCount"] = len(picked)
    if mismatches or len(picked) != len(targets):
        failures.append(
            f"only {len(picked)} of {len(targets)} direct hits matched editable objects"
        )
    print("direct hits", len(picked), "mismatches", mismatches[:3], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--game", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--stage", choices=["opening", "board", "both"], default="both")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    report = {
        "workbench": hashlib.sha256(WORKBENCH.read_bytes()).hexdigest(),
        "game": hashlib.sha256(args.game.read_bytes()).hexdigest(),
    }
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            channel="chrome", args=["--enable-unsafe-swiftshader"]
        )
        report["browser"] = browser.version
        page = browser.new_page(offline=True, viewport={"width": 1440, "height": 940})
        page.set_default_timeout(15000)
        try:
            run(page, args.game, args.out, report, args.stage)
            report["passed"] = True
        except Exception as e:
            report.update(passed=False, error=str(e))
            page.screenshot(path=args.out / "failure.png")
            raise
        finally:
            (args.out / "report.json").write_text(
                json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8"
            )
            browser.close()

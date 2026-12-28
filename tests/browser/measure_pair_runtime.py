"""Compare native RAF delivery and actual recording points for a pair-order playable."""

import argparse
import hashlib
import itertools
import json
import math
import statistics
from pathlib import Path

from playwright.sync_api import sync_playwright
from review_test_support import WORKBENCH, live_frame
from verify_pair_replay import OPENINGS

SIZE = {"width": 337, "height": 599}
HOOK = """(() => {
  // Save the real browser clock before the game installs its pause/replay clock.
  const raf=requestAnimationFrame.bind(window), clock=performance.now.bind(performance);
  const cancel=cancelAnimationFrame.bind(window), times=[];
  window.measureStart=()=>{times.length=0;id=raf(loop)};
  function loop(){times.push(clock());id=raf(loop)}
  let id;
  window.measureStop=()=>{cancel(id);return times.slice()};
  if (self===top) {
    window.points=[];
    addEventListener('message',({source,data})=>{
      if(source!==document.querySelector('#game-frame')?.contentWindow ||
         data?.type!=='recordedFrame')return;
      const p=data.payload;
      points.push({ms:p.metrics.elapsedMs, method:p.localState, profile:p.profile,
        cost:p.sampleCost, serial:p.serial, input:p.highlight==='input'});
    });
  }
})()"""


def measure(page, game, perform):
    page.evaluate("points.length=0")
    game.evaluate("measureStart()")
    perform()
    times = game.evaluate("measureStop()")
    intervals = [round(b - a, 2) for a, b in itertools.pairwise(times)]
    points = page.evaluate("points")
    costs = [p["cost"] for p in points if "cost" in p]
    result = {
        "fps": round(1000 * len(intervals) / (times[-1] - times[0]), 2),
        "durationMs": round(times[-1] - times[0], 2),
        "p95Ms": sorted(intervals)[math.ceil(len(intervals) * 0.95) - 1],
        "maxMs": max(intervals),
        "gaps50": sum(v >= 50 for v in intervals),
        "states": sum(p.get("method") == "2d" for p in points),
        "medianReportedCostMs": round(statistics.median(costs), 2) if costs else None,
    }
    print(result, flush=True)
    return {**result, "intervalsMs": intervals, "points": points}


def play(page, game, cols, moves, remaining):
    rect = game.locator("#tiles").bounding_box()

    def center(n):
        return (
            rect["x"] + rect["width"] * (n % cols + 0.5) / cols,
            rect["y"] + rect["height"] * (n // cols + 0.5) / (4 if cols == 4 else 10),
        )

    for index, (start, end, choice) in enumerate(moves):
        page.mouse.move(*center(start))
        page.mouse.down()
        if end is not None:
            page.mouse.move(*center(end), steps=6)
        page.mouse.up()
        if choice is not None:
            game.wait_for_function(
                "document.querySelector('#board').dataset.phase==='choosing'"
            )
            page.mouse.click(*center(choice))
        game.wait_for_function(
            """n=>document.querySelector('#board').dataset.phase==='idle' &&
              document.querySelectorAll('#tiles .piece').length===n""",
            arg=remaining - 2 * (index + 1) or 80,
        )
        page.wait_for_timeout(175 if cols == 4 else 240)


def run(browser, path, game_path):
    page = browser.new_page(
        offline=True,
        device_scale_factor=1,
        viewport={"width": 1600, "height": 1000} if path else SIZE,
    )
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(HOOK)
    page.goto((path or game_path).resolve().as_uri())
    if path:
        page.locator("#file-input").set_input_files(game_path.resolve())
        page.locator("#game-frame").wait_for(state="attached")
        game = live_frame(page)
    else:
        game = page.main_frame
    game.wait_for_function(
        "document.querySelectorAll('.customers canvas[data-ready=true]').length===3"
    )
    page.wait_for_timeout(1200)
    if path and game.evaluate("innerWidth!==337||innerHeight!==599"):
        page.locator("#aspect-ratio").select_option("custom")
        for k, v in SIZE.items():
            field = page.locator("#viewport-" + k)
            field.fill(str(v))
            field.press("Enter")
        page.wait_for_timeout(1150)
    assert game.evaluate("innerWidth===337 && innerHeight===599")
    count = game.locator("#tiles .piece").count()
    lesson = [(a, b, None) for a, b in OPENINGS[count]]
    report = {"sha256": hashlib.sha256((path or game_path).read_bytes()).hexdigest()}
    report["opening"] = measure(page, game, lambda: page.wait_for_timeout(3000))
    report["tutorial"] = measure(page, game, lambda: play(page, game, 4, lesson, count))
    page.wait_for_timeout(2200)
    assert game.locator("#tiles .piece").count() == 80
    report["board"] = measure(page, game, lambda: page.wait_for_timeout(6000))

    # Read the built-in hint for a fresh copy of the currently visible board.
    # Only real pointer gestures update the game.
    def hints():
        for _ in range(8):
            yield game.evaluate("""()=>{
              const board=Array(80).fill(null);
              for(const el of document.querySelectorAll('#tiles .piece'))
                board[+el.dataset.index]={id:+el.dataset.id,kind:+el.dataset.kind};
              const m=PairRules.findMove(board);
              const targets=PairRules.inspect(board,m.from,m.direction,m.steps).targets;
              return [m.from,m.direction?m.anchor:null,targets.length>1?m.target:null];
            }""")

    report["playing"] = measure(page, game, lambda: play(page, game, 8, hints(), 80))
    assert game.locator("#tiles .piece").count() == 64
    assert not errors, errors
    if path:
        assert report["board"]["states"] and report["playing"]["states"], (
            "recording stalled"
        )
    page.close()
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--game", type=Path, required=True)
    parser.add_argument(
        "--baseline", type=Path, help="Optional previous distribution directory"
    )
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--chromium", type=Path)
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    cases = {"direct": None}
    for edition, entry in [
        ("full", WORKBENCH),
        ("lite", WORKBENCH.with_name("playable-workbench-lite.html")),
    ]:
        if args.baseline:
            cases["before-" + edition] = args.baseline / entry.name
        cases[edition] = entry
    with sync_playwright() as pw:
        options = (
            {"executable_path": str(args.chromium)}
            if args.chromium
            else {"channel": "chrome"}
        )
        browser = pw.chromium.launch(**options)
        data = {
            "browser": browser.version,
            "viewport": SIZE,
            "game": args.game.name,
            "cases": {},
        }
        for name, path in cases.items():
            print(name, flush=True)
            data["cases"][name] = run(browser, path, args.game)
            (args.out / "performance.json").write_text(
                json.dumps(data, ensure_ascii=False, indent=2), encoding="utf8"
            )
        browser.close()

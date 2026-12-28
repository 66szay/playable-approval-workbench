"""Offline demo only. Exercise pending history suggestions without approving any package."""

import hashlib
import json

from playwright.sync_api import expect, sync_playwright
from review_test_support import APPROVAL_DEMO, ROOT, WORKBENCH, live_frame, read_export

OUTPUT = ROOT / "evidence" / "state-timeline" / "approval"


def download(page, selector):
    with page.expect_download() as saved:
        page.locator(selector).click()
    result = saved.value
    return result.suggested_filename, json.loads(result.path().read_text(encoding="utf-8-sig"))


def verify(page):
    errors = []
    digest = hashlib.sha256(WORKBENCH.read_bytes()).hexdigest()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(10000)
    page.goto(WORKBENCH.as_uri())
    loc = page.locator
    page.evaluate("""() => {
      window.stops=[];
      addEventListener('message', ({source,data})=>{
        if (source !== document.querySelector('#game-frame')?.contentWindow ||
            data?.type !== 'recordedFrame' || !data.payload.stop) return;
        const {serial,metrics,stateOnly,blob} = data.payload;
        stops.push({serial,ms:metrics.elapsedMs,stateOnly,image:!!blob});
      });
    }""")
    loc("#file-input").set_input_files(APPROVAL_DEMO)
    expect(loc("#timeline-play")).to_be_enabled()
    game = live_frame(page)
    game.locator("#collect").click()
    expect(game.locator("#score")).to_have_text("2")
    game.wait_for_function("!document.getAnimations().length")
    point = game.locator("#collect").evaluate("""el=>{
      const box=el.getBoundingClientRect();
      return [(box.left+box.width/2)/innerWidth,(box.top+box.height/2)/innerHeight];
    }""")
    loc("#pause-button").click()
    page.wait_for_function("stops.length")
    target = page.evaluate("stops.at(-1)")
    assert target["stateOnly"] and not target["image"]
    loc("#pause-button").click()
    expect(loc("#pause-label")).to_have_text("暂停")
    # The demo publishes its new value as normal gameplay can do. The editor
    # must still offer the earlier historical value as the proposal baseline.
    game.evaluate("playableReviewParams.apply({'reward.points':9})")
    game.locator("#collect").click()
    expect(game.locator("#score")).to_have_text("11")
    game.wait_for_function("!document.getAnimations().length")
    loc("#timeline-seek").evaluate(
        """(el, ms)=>{
      el.value=ms; el.dispatchEvent(new Event('input',{bubbles:true}));
    }""",
        target["ms"],
    )
    expect(loc("#timeline-screen")).to_have_attribute("data-rendered", str(target["serial"]))
    box = loc("#timeline-image").bounding_box()
    page.mouse.click(box["x"] + point[0] * box["width"], box["y"] + point[1] * box["height"])
    expect(loc("#history-name")).to_have_text("积分领取按钮")
    before = game.evaluate("""() => [playableReviewParams.get('reward.points'),
       playableReviewScene.inspect('collect').position,document.querySelector('#score').textContent]""")
    loc("#history-propose").click()
    editor = loc("#history-edit-dialog")
    expect(editor).to_be_visible()
    amount = editor.locator('[data-param-path="reward.points"] input[type=number]')
    axis = editor.locator("[data-field=position][data-axis=x]")
    expect(amount).to_have_value("2")
    expect(axis).to_have_value("0")
    axis.fill("17")
    amount.fill("101")
    loc("#history-edit-save").click()
    expect(editor).to_be_visible()
    assert amount.evaluate("e=>e.validity.rangeOverflow")
    amount.fill("7")
    loc("#history-edit-note").fill("领取按钮向右移动，单次奖励调整为 7 分。")
    editor.screenshot(path=OUTPUT / "editor.png")
    loc("#history-edit-save").click()
    expect(editor).to_be_hidden()
    assert before == game.evaluate("""() => [playableReviewParams.get('reward.points'),
       playableReviewScene.inspect('collect').position,document.querySelector('#score').textContent]""")
    session = read_export(page)["sessions"][0]
    rows = [r for r in session["records"] if r["kind"] == "historyProposal"]
    assert len(rows) == 1, rows
    row = rows[0]
    assert row["status"] == "pending" and row["recordedFrame"] == target["serial"]
    assert row["elapsedMs"] == target["ms"] and row["target"]["id"] == "collect"
    assert row["transforms"][0]["before"]["position"] == [0, 0, 0]
    assert row["transforms"][0]["after"]["position"] == [17, 0, 0]
    assert len(row["parameters"]) == 1
    change = row["parameters"][0]
    assert change["path"] == "reward.points" and change["before"] == 2 and change["after"] == 7
    assert row["screenshot"]["dataUrl"].startswith('data:image/jpeg;base64,') and "decision" not in row
    assert row["target"]["bounds"]["w"] > 0
    original = hashlib.sha256(APPROVAL_DEMO.read_bytes()).hexdigest()
    loc("[data-work=packages]").click()
    loc("#pkg-check").click()
    approval = loc("#pkg-approval")
    expect(loc("#pkg-history-proposals")).to_be_visible()
    expect(loc("#pkg-history-list")).to_contain_text("reward.points")
    expect(loc("#pkg-replay-picture")).to_be_visible()
    expect(loc("#pkg-include-replay")).to_be_checked()
    approval.screenshot(path=OUTPUT / "pending.png")
    name, pending = download(page, "#pkg-history-export")
    assert name == "workbench.proposals.json"
    assert pending["html_sha256"] == original and "decision" not in pending
    assert len(pending["history_proposals"]) == 1
    suggestion = pending["history_proposals"][0]
    for key in ["parameters", "transforms", "status", "recordedFrame", "note", "targets"]:
        assert suggestion[key] == row[key]
    reference = pending["preview_reference"]
    assert reference["source"] == "preview-state" and reference["recorded_frame"] == target["serial"]
    assert reference["image"] == row["screenshot"]["dataUrl"]
    # Validate the ordinary changes-requested export using only the bundled test fixture.
    loc("#pkg-check").click()
    expect(loc("#pkg-include-replay")).to_be_checked()
    loc("#pkg-include-replay").uncheck()
    loc("#pkg-scene-note").fill("demo layout check")
    loc("#pkg-param-note").fill("demo parameter check")
    loc("#pkg-reviewer").fill("offline automated test")
    name, changes = download(page, "#pkg-approval [value=changes]")
    assert name == "workbench.changes.json"
    assert changes["html_sha256"] == original and changes["decision"] == "changes-requested"
    assert "preview_reference" not in changes and changes["history_proposals"] == [suggestion]
    loc("#timeline-live").click()
    expect(game.locator("#score")).to_have_text("11")
    live = game.evaluate("""() => ({points:playableReviewParams.get('reward.points'),
        position:playableReviewScene.inspect('collect').position})""")
    assert live == {"points": 9, "position": [0, 0, 0]}
    loc("#file-input").set_input_files(
        {
            "name": "second-demo.html",
            "mimeType": "text/html",
            "buffer": APPROVAL_DEMO.read_bytes() + b"\n",
        }
    )
    expect(loc("#timeline-play")).to_be_enabled()
    loc("[data-work=packages]").click()
    loc("#pkg-check").click()
    expect(approval).to_be_visible()
    expect(loc("#pkg-history-proposals")).to_be_hidden()
    expect(loc("#pkg-history-list")).to_be_empty()
    assert not errors, errors
    return {
        "workbenchSha256": digest,
        "fixture": APPROVAL_DEMO.name,
        "target": target,
        "proposalExport": pending,
        "reviewRecordMatched": True,
        "changesExportMatched": True,
        "outOfRangeBlocked": True,
        "liveAfterReturn": live,
        "packageSwitchCleared": True,
        "pageErrors": errors,
    }


if __name__ == "__main__":
    OUTPUT.mkdir(exist_ok=True, parents=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            page = browser.new_page(offline=True, viewport={"width": 1440, "height": 1260})
            result = verify(page)
            (OUTPUT / "verification.json").write_text(
                json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
            )
            print(json.dumps(result, ensure_ascii=False))
        finally:
            browser.close()

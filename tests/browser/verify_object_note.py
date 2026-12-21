"""Check that workspace notes capture the selected objects when the editor opens."""

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame, read_export
from verify_brush import drag
from verify_history_hierarchy import GAME, point, tree_item
from verify_history_objects import CUSTOM


def verify(page):
    loc = page.locator
    page.goto(WORKBENCH.as_uri())
    loc("#file-input").set_input_files(
        {"name": "object-note.html", "mimeType": "text/html", "buffer": GAME}
    )
    expect(loc("#timeline-prev")).to_be_enabled()
    button = loc("#stage-well #object-note-button")
    dialog = loc("#object-note-dialog")
    text = loc("#object-note-text")
    save = loc("#object-note-save")

    def check_floating_button(outline):
        expect(dialog).to_be_hidden()
        expect(button.locator("svg")).to_be_visible()
        expect(loc(outline)).to_be_visible()
        box = button.bounding_box()
        target = loc(outline).bounding_box()
        assert box["width"] == box["height"] == 28
        assert abs(box["x"] + 14 - target["x"] - target["width"]) <= 32
        assert abs(box["y"] + 14 - target["y"]) <= 32

    expect(button).to_be_hidden()
    tree_item(page, "alpha").click()
    expect(button).to_be_visible()
    expect(button).to_have_attribute("aria-label", "对象批注")
    expect(dialog).to_be_hidden()
    loc("#attach-object").uncheck()
    loc("#note-text").fill("画面草稿")
    button.click()
    expect(dialog).to_be_visible()
    expect(text).to_be_focused()
    expect(loc("#pause-label")).to_have_text("继续")
    expect(loc("#object-note-targets")).to_contain_text("button#alpha")
    text.fill("  ")
    expect(save).to_be_disabled()
    text.fill("单个对象")
    expect(save).to_be_enabled()
    # A late change in the game must not rewrite the state being annotated.
    live_frame(page).locator("#alpha").evaluate(
        "el => el.style.transform = 'translateX(24px)'"
    )
    text.press("Control+Enter")
    expect(dialog).to_be_hidden()
    expect(button).to_be_visible()
    expect(loc("#journal-rows .journal-row").first).to_contain_text("查看对象状态")
    expect(loc("#note-text")).to_have_value("画面草稿")
    expect(loc("#attach-object")).not_to_be_checked()
    loc("#add-note").click()
    loc("#clear-selection").click()
    expect(button).to_be_hidden()

    tree_item(page, "alpha").click()
    tree_item(page, "charlie").click(modifiers=["Control"])
    expect(loc("#object-name")).to_have_text("已选 2 个对象")
    check_floating_button("#selection-box")
    loc("#brush-button").click()
    drag(page, loc("#brush-layer"), (0.1, 0.2), (0.5, 0.6))
    button.click()
    expect(loc("#object-note-targets strong")).to_have_count(2)
    text.fill("取消的批注")
    loc("#object-note-cancel").click()
    expect(dialog).to_be_hidden()
    expect(button).to_be_visible()
    button.click()
    expect(text).to_have_value("")
    text.fill("多个对象")
    save.click()
    expect(loc("#brush-save")).to_be_enabled()
    loc("#brush-clear").click()
    loc("#brush-button").click()

    loc("#timeline-prev").click()
    expect(loc("#timeline-screen[data-rendered]")).to_be_visible()
    expect(button).to_be_hidden()
    serial = int(loc("#timeline-image").get_attribute("data-serial"))
    point(page, "#timeline-image", "bravo")
    expect(loc("#history-name")).to_have_text("button#bravo")
    check_floating_button(".history-box.primary-box")
    marks = loc("#timeline-marks").text_content()
    button.click()
    text.press("Escape")
    check_floating_button(".history-box.primary-box")
    expect(loc("#timeline-marks")).to_have_text(marks)
    expect(loc("#history-name")).to_have_text("button#bravo")
    button.click()
    text.fill("历史对象")
    save.click()
    loc("#timeline-live").click()
    expect(button).to_be_visible()

    records = read_export(page)["sessions"][0]["records"]
    notes = [r for r in records if r["kind"] == "annotation"]
    assert [r["text"] for r in notes] == [
        "单个对象",
        "画面草稿",
        "多个对象",
        "历史对象",
    ]
    single, ordinary, group, history = notes
    assert all(n["objectNote"] and "drawing" not in n for n in (single, group, history))
    assert single["frameSource"] == group["frameSource"] == "runtime"
    assert single["target"]["name"] == "button#alpha"
    assert single["target"]["transform"]["position"] == [0, 0, 0]
    assert ordinary["target"] is None
    assert group["target"]["name"] == "button#charlie"
    assert {n["name"]: n["transform"]["position"][0] for n in group["targets"]} == {
        "button#alpha": 24,
        "button#charlie": 0,
    }
    assert (
        history["frameSource"] == "recording"
        and history["target"]["name"] == "button#bravo"
    )
    assert (
        history["recordedFrame"]
        == history["target"]["history"]["recordedFrame"]
        == serial
    )
    page.evaluate("""() => Object.defineProperty(navigator, 'clipboard', {
        value: {writeText: async text => {window.summary = text}}
    })""")
    loc("#copy-summary").click()
    summary = page.evaluate("window.summary")
    assert "对象批注" in summary and "现场对象 button#charlie" in summary
    assert "历史对象 button#bravo" in summary and '"position":[24,0,0]' in summary
    loc("#file-input").set_input_files(
        {"name": "custom.html", "mimeType": "text/html", "buffer": CUSTOM}
    )
    expect(loc("#adapter-label")).to_have_text("custom")
    expect(button).to_be_hidden()
    loc("#tree-list .tree-item").filter(has_text="Blue coin").click()
    button.click()
    text.fill("公开状态")
    save.click()
    custom = read_export(page)["sessions"][0]["records"][-1]
    assert custom["target"]["path"] == "Board/coin"
    assert custom["target"]["reviewState"] == {"points": 2}


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        page = browser.new_page(offline=True, viewport={"width": 1440, "height": 940})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        verify(page)
        assert not errors, errors
        print(
            "PASS workspace object notes, ordinary draft isolation and historical selection"
        )
        browser.close()

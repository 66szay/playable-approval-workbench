"""Check recorded scene navigation, note context and restart isolation in both editions."""
from playwright.sync_api import expect, sync_playwright
from review_test_support import APPROVAL_DEMO, WORKBENCH, live_frame


def verify(browser, html, out=None):
    lite = html.stem.endswith('-lite')
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 900})
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.set_default_timeout(7000)
    page.goto(html.as_uri())
    find = page.locator
    toggle, menu = find('#scene-switch'), find('#scene-menu')
    expect(toggle).to_be_hidden()
    find('#file-input').set_input_files(APPROVAL_DEMO)
    expect(find('#timeline-play')).to_be_enabled()
    frame = live_frame(page)
    game = page.frame_locator('#game-frame')
    game.locator('#collect').click()
    expect(game.locator('#score')).to_have_text('2')
    start = int(find('#timeline-seek').get_attribute('max'))
    if not lite:
        frame.evaluate("""window.playableReviewEvent('scene', {
          name: '积分到账', description: '查看 <b>积分</b> 与领取按钮'
        })""")
    page.wait_for_function("ms => +document.querySelector('#timeline-seek').max > ms + 350", arg=start)
    find('#pause-button').click()
    expect(find('#pause-label')).to_have_text('继续')
    toggle.click()
    expect(menu).to_be_visible()
    if not lite:
        expect(menu).to_contain_text('积分到账')
        expect(menu).to_contain_text('<b>积分</b>')
        expect(menu.locator('b')).to_have_count(0)
    first = find('#scene-list button').last
    serial = first.get_attribute('data-serial')
    first.click()
    expect(menu).to_be_hidden()
    expect(find('#timeline-image')).to_have_attribute('data-serial', serial)
    expect(find('#scene-label')).to_contain_text('回看')
    if lite:
        find('#brush-button').click()
    find('#note-text').fill('积分按钮偏小')
    find('#add-note').click()
    if lite:
        find('#close-note').click()
    toggle.focus()
    page.keyboard.press('Enter')
    selected = menu.locator('[aria-pressed=true]')
    expect(selected).to_be_focused()
    expect(selected).to_contain_text('积分按钮偏小')
    expect(selected).to_have_attribute('data-serial', serial)
    if out:
        page.screenshot(path=out / (html.stem + '-scenes.png'))
    page.keyboard.press('Escape')
    expect(menu).to_be_hidden()
    expect(toggle).to_be_focused()
    expect(find('#timeline-screen')).to_be_visible()
    toggle.click()
    find('#scene-live').click()
    expect(find('#timeline-screen')).to_be_hidden()
    expect(game.locator('#score')).to_have_text('2')
    assert not frame.is_detached()
    toggle.click()
    find('#scene-restart').click()
    expect(game.locator('#score')).to_have_text('0')
    assert frame.is_detached()
    expect(find('#timeline-play')).to_be_enabled()
    for mode in ('portrait', 'custom'):
        page.set_viewport_size({'width': 320, 'height': 800})
        find('#aspect-ratio').select_option(mode)
        toggle.click()
        expect(menu).to_be_visible()
        expect(menu).not_to_contain_text('积分按钮偏小')
        expect(menu).not_to_contain_text('积分到账')
        box = menu.bounding_box()
        assert box['x'] >= 0 and box['x'] + box['width'] <= 320
        page.keyboard.press('Escape')
    assert not errors, errors
    page.close()
    print(html.name, 'scene menu passed')


if __name__ == '__main__':
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(channel='chrome')
        for path in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
            verify(chrome, path)
        chrome.close()

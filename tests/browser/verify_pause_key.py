"""Trusted P presses in the host, sandbox and recorded playback, offline in Chrome."""
import json

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame


GAME = b"""<!doctype html><style>
  body {margin: 10px} canvas, button, input, textarea, div {display:block; margin-bottom: 8px}
  div {min-height:24px; border:1px solid gray}
</style>
<canvas width="100" height="60"></canvas>
<button id="collect">0</button><input id="field"><textarea></textarea>
<div contenteditable="true"></div>
<button id="open">open</button><dialog><button id="dismiss">close</button></dialog>
<script>
  window.ticks = 0;
  window.keys = [];
  const ctx = document.querySelector('canvas').getContext('2d');
  function tick() {
    ctx.fillStyle = 'hsl(' + (++ticks % 360) + ',90%,50%)';
    ctx.fillRect(0,0,100,60);
    requestAnimationFrame(tick);
  }
  tick();
  const collect = document.querySelector('#collect');
  collect.onclick = () => collect.textContent = String(+collect.textContent + 1);
  const dialog = document.querySelector('dialog');
  document.querySelector('#open').onclick = () => dialog.showModal();
  document.querySelector('#dismiss').onclick = () => dialog.close();
  for (const type of ['keydown', 'keyup']) addEventListener(type, event => {
    if (event.code === 'KeyP') keys.push(type);
  }, true);
</script>"""


def held_p(page):
    # Repeated CDP keydown events have the browser's trusted repeat flag.
    page.keyboard.down('p')
    for _ in range(3):
        page.keyboard.down('p')
    page.keyboard.up('p')


def modifiers(page):
    for modifier in ('Shift', 'Alt', 'Control', 'Meta'):
        page.keyboard.press(modifier + '+p')


def verify(browser, path):
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 960})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(8000)
    page.goto(path.as_uri())
    # Count actual toggle actions so an even number of wrong toggles cannot hide a regression.
    page.evaluate("""() => {
        window.pauseClicks = 0;
        document.getElementById('pause-button').addEventListener('click', () => pauseClicks++, true);
        window.addEventListener('keydown', e => {
            if (e.code === 'KeyP' && (e.ctrlKey || e.metaKey)) e.preventDefault();
        });
    }""")
    page.keyboard.press('p')
    page.locator('#file-input').set_input_files(
        {'name': 'pause-key.html', 'mimeType': 'text/html', 'buffer': GAME})
    pause = page.locator('#pause-button')
    label = page.locator('#pause-label')
    expect(pause).to_be_enabled()
    expect(pause).to_have_attribute('aria-keyshortcuts', 'P')
    game = live_frame(page)
    game.wait_for_function('window.ticks > 3')
    game.evaluate("""() => addEventListener('keydown', e => {
        if (e.code === 'KeyP' && (e.ctrlKey || e.metaKey)) e.preventDefault();
    })""")

    def check_clicks(expected):
        actual = page.evaluate('pauseClicks')
        assert actual == expected, (path.name, 'pause clicks', actual, expected)

    def frozen():
        before = game.evaluate('ticks')
        page.wait_for_timeout(220)
        assert game.evaluate('ticks') == before, (path.name, 'game advanced during pause')
        return before

    def resume(tick):
        page.keyboard.press('p')
        expect(label).to_have_text('暂停')
        game.wait_for_function('tick => ticks > tick + 2', arg=tick)

    # P must reach editable controls in either document, including game input and modal UI.
    page.locator('[data-work=packages]').click()
    name = page.locator('#pkg-name')
    name.fill('')
    page.keyboard.press('p')
    expect(name).to_have_value('p')
    page.locator('#skill-guide-button').click()
    expect(page.locator('#skill-guide')).to_be_visible()
    page.keyboard.press('p')
    page.keyboard.press('Escape')
    expect(page.locator('#skill-guide')).to_be_hidden()
    pause.focus()
    modifiers(page)
    for selector in ('input', 'textarea', '[contenteditable]'):
        field = game.locator(selector)
        field.focus()
        page.keyboard.press('p')
        if selector == '[contenteditable]':
            expect(field).to_have_text('p')
        else:
            expect(field).to_have_value('p')
    game.locator('#open').click()
    expect(game.locator('dialog')).to_be_visible()
    page.keyboard.press('p')
    game.locator('#dismiss').click()
    collect = game.locator('#collect')
    collect.focus()
    modifiers(page)
    page.wait_for_timeout(120)
    check_clicks(0)
    expect(label).to_have_text('暂停')

    # Host and sandbox each dispatch only one toggle, even with auto-repeat.
    pause.focus()
    held_p(page)
    expect(label).to_have_text('继续')
    tick = frozen()
    if page.locator('[data-work=review]').count():
        page.locator('[data-work=review]').click()
    else:
        page.locator('#brush-button').click()
    note = page.locator('#note-text')
    note.focus()
    page.keyboard.press('p')
    expect(note).to_have_value('p')
    note.fill('')
    if page.locator('#brush-layer').is_visible():
        page.locator('#brush-button').click()
    pause.focus()
    expect(label).to_have_text('继续')
    check_clicks(1)
    resume(tick)
    check_clicks(2)
    collect.click()
    expect(collect).to_be_focused()
    expect(collect).to_have_text('1')
    game.evaluate('keys.length = 0')
    held_p(page)
    expect(label).to_have_text('继续')
    tick = frozen()
    check_clicks(3)
    resume(tick)
    check_clicks(4)
    assert game.evaluate('keys') == [], 'P leaked into gameplay'

    # Editable fields above must never be recorded as game state. Hide them
    # once the input guards have been checked and collect a redrawable interval.
    game.evaluate("""() => document.querySelectorAll('input,textarea,[contenteditable]').forEach(el=>el.style.display='none')""")
    start = float(page.locator('#timeline-seek').get_attribute('max'))
    # Keep a wide time window so the replay cannot reach its end during the key checks.
    page.wait_for_function("t=>Number(document.getElementById('timeline-seek').max)>t+1750",arg=start)
    play = page.locator('#timeline-play')
    screen = page.locator('#timeline-screen')
    image = page.locator('#timeline-image')
    page.locator('#timeline-rate').select_option('0.25')
    play.click()
    expect(screen).to_be_visible()
    expect(page.locator('#status-dot')).to_have_attribute('data-state', 'paused')
    expect(play).to_have_attribute('aria-label', '暂停回放')
    expect(label).to_have_text('继续试玩')
    page.keyboard.press('p')
    expect(play).to_have_attribute('aria-label', '回放')
    serial = image.get_attribute('data-serial')
    tick = frozen()
    page.wait_for_timeout(400)
    expect(image).to_have_attribute('data-serial', serial)
    expect(screen).to_be_visible()
    page.keyboard.press('p')
    expect(play).to_have_attribute('aria-label', '暂停回放')
    page.wait_for_function("s => Number(document.getElementById('timeline-image').dataset.serial) > s",
                           arg=int(serial))
    assert game.evaluate('ticks') == tick
    check_clicks(4)
    page.locator('#timeline-live').click()
    expect(screen).to_be_hidden()
    expect(label).to_have_text('继续')
    assert game.evaluate('ticks') == tick
    resume(tick)
    collect.click()
    expect(collect).to_have_text('2')
    check_clicks(5)
    assert not errors, errors
    page.close()
    return {'hostAndSandbox': True, 'longPress': True, 'textAndDialogGuards': True,
            'modifiedKeysIgnored': True, 'gameplayKeysLeaked': 0, 'playbackIsolated': True,
            'liveClicks': 2, 'pageErrors': errors}


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        try:
            print(json.dumps({'browser': browser.version, 'offline': True,
                              'full': verify(browser, WORKBENCH),
                              'lite': verify(browser, WORKBENCH.with_name('playable-workbench-lite.html'))}))
        finally:
            browser.close()

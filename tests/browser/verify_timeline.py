"""Exercise frame contents, change markers, journal, ink and approval on both editions."""
import base64
import io
import json
import hashlib
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from review_test_support import APPROVAL_DEMO, WORKBENCH, live_frame, read_export

# Colour changes are driven by the test, not fixed delays or hardcoded frame indices.
GAME = b"""<!doctype html><style>body{margin:0}canvas{position:fixed;inset:0;width:100%;height:100%}</style>
<canvas id="stage"></canvas><canvas id="hud"></canvas>
<script>
const a=stage.getContext('2d'), b=hud.getContext('2d');
window.tint='#eb2622';window.steps=0;
function tick() {
  steps++;
  a.fillStyle=tint; a.fillRect(0,0,300,150);
  b.fillStyle='#26cd4b'; b.fillRect(0,0,300,24);
  requestAnimationFrame(tick);
}
tick();
</script>"""


def pixels(data):
    img = Image.open(io.BytesIO(data)).convert('RGB')
    return [img.getpixel((img.width // 3, int(img.height * y))) for y in (0.07, 0.6)]


def verify(browser, html, lite):
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 900})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_default_timeout(8500)
    # This suite checks recorded pixels and annotated screenshot export in legacy mode.
    page.goto(html.as_uri() + '#image-replay')
    loc = page.locator
    loc('#file-input').set_input_files({'name': 'timeline.html', 'mimeType': 'text/html', 'buffer': GAME})
    expect(loc('#timeline-play')).to_be_enabled()
    if not lite:
        expect(loc('#journal-panel #timeline')).to_be_visible()
    game = live_frame(page)
    image = loc('#timeline-image')
    slider = loc('#timeline-seek')
    cards = loc('#timeline-keys .tl-key')
    ticks = loc('#timeline-ticks .tl-tick')
    expect(loc('.tl-key').first).to_be_visible()
    loc('#timeline-record').click()
    expect(loc('#timeline-record')).to_have_attribute('aria-pressed', 'false')
    last = slider.get_attribute('max')
    page.wait_for_timeout(400)
    assert slider.get_attribute('max') == last
    loc('#timeline-record').click()
    page.wait_for_function("old=>+document.querySelector('#timeline-seek').max>+old+350", arg=last)
    loc('#pause-button').click()
    pause = loc('.tl-key[data-kind="暂停"]').first
    expect(pause).to_be_visible()
    at_pause = int(slider.input_value())
    serial = pause.get_attribute('data-serial')
    loc('#pause-button').click()
    expect(loc('#pause-label')).to_have_text('暂停')
    game.evaluate("window.tint='#2748ed'")
    # The browser may also have recorded a loading transition before the
    # first pause. Inspect the colour transition *after* that marker.
    change = loc('.tl-key[data-kind="暂停"] ~ .tl-key[data-kind="画面变化"]').first
    expect(change).to_be_visible()
    expect(cards).to_have_count(2)
    expect(change.locator('span')).to_be_hidden()
    change_serial = change.get_attribute('data-serial')
    change.hover()
    expect(change.locator('span')).to_be_visible()
    expect(change.locator('b')).to_have_text('画面变化')
    expect(change.locator('time')).to_be_visible()
    expect(pause.locator('span')).to_be_hidden()
    expect(loc('#timeline-hint')).to_be_visible()
    expect(loc('#timeline-hint span')).to_contain_text('#' + change.get_attribute('data-serial'))
    hint = loc('#timeline-hint img')
    hint.evaluate('image => image.decode()')
    preview = pixels(hint.screenshot())
    assert preview[1][2] > 185, (html.name, preview, loc('#timeline-keys').inner_text())
    expect(image).to_be_hidden()
    # A second pause evicts the red thumbnail. The two cards remain in time
    # order, while every sampled event stays available on the rail.
    loc('#pause-button').click()
    expect(cards.last).to_have_attribute('data-kind', '暂停')
    expect(cards.first).to_have_attribute('data-serial', change_serial)
    latest = cards.last.get_attribute('data-serial')
    expect(cards).to_have_count(2)
    expect(loc(f'.tl-key[data-serial="{serial}"]')).to_have_count(0)
    expect(loc('#timeline-hint')).to_be_hidden()
    loc('#timeline-pin').focus()
    page.keyboard.press('Tab')
    expect(cards.first).to_be_focused()
    expect(cards.first.locator('span')).to_be_visible()
    expect(cards.last.locator('span')).to_be_hidden()
    expect(loc('#timeline-hint')).to_have_attribute('data-serial', change_serial)
    slider.focus()
    expect(cards.first.locator('span')).to_be_hidden()
    expect(loc('#timeline-hint')).to_be_hidden()
    # Clicking an ordinary position must select the sampled frame previewed
    # there, including when the sampling intervals are uneven.
    rail = slider.bounding_box()
    spot = {'x': int(rail['width'] * .63), 'y': int(rail['height'] * .55)}
    slider.hover(position=spot)
    expect(loc('#timeline-hint')).to_be_visible()
    shown_on_rail = loc('#timeline-hint').get_attribute('data-serial')
    slider.click(position=spot)
    expect(image).to_have_attribute('data-serial', shown_on_rail)
    cards.first.click()
    expect(image).to_have_attribute('data-serial', change_serial)
    slider.press('Shift+ArrowLeft')
    expect(image).to_have_attribute('data-serial', serial)
    slider.press('Shift+ArrowRight')
    expect(image).to_have_attribute('data-serial', change_serial)
    # Return to the first genuine pause from its coloured marker. The blue
    # game must stay frozen behind the red historical picture.
    marker = loc(f'.tl-tick[data-serial="{serial}"]')
    expect(marker).to_have_attribute('data-kind', '暂停')
    assert ticks.count() >= 3
    assert ticks.evaluate_all("items => new Set(items.map(i => getComputedStyle(i,'::before').backgroundColor)).size") >= 2
    marker.hover()
    expect(loc('#timeline-hint')).to_have_attribute('data-serial', serial)
    expect(loc('#timeline-hint span')).to_contain_text('暂停')
    hint.evaluate('img => img.decode()')
    assert pixels(hint.screenshot())[1][0] > 190
    marker.click()
    expect(slider).to_be_focused()
    expect(image).to_have_attribute('data-serial', serial)
    expect(loc('#status-dot')).to_have_attribute('data-state', 'paused')
    image.evaluate('image => image.decode()')
    frozen = game.evaluate('steps')
    assert int(slider.input_value()) == at_pause
    green, red = pixels(image.screenshot())
    assert green[1] > 170 and red[0] > 190 and red[2] < 80, (green, red)
    slider.press('ArrowRight')
    assert int(slider.input_value()) > at_pause
    loc('#timeline-prev').click()
    expect(image).to_have_attribute('data-serial', serial)
    loc('#timeline-pin').click()
    expect(marker).to_have_attribute('data-kind', '已标记')
    expect(loc(f'#timeline-marks option[value="{serial}"]')).to_contain_text('标记')
    loc('#brush-button').click()
    ink = loc('#brush-layer')
    box = ink.bounding_box()
    page.mouse.move(box['x'] + box['width'] * .2, box['y'] + box['height'] * .3)
    page.mouse.down()
    page.mouse.move(box['x'] + box['width'] * .7, box['y'] + box['height'] * .4, steps=6)
    page.mouse.up()
    loc('#note-text').fill('painted red frame')
    loc('#brush-save').click()
    expect(marker).to_have_attribute('data-kind', '批注')
    expect(loc(f'#timeline-marks option[value="{serial}"]')).to_contain_text('批注')
    # Pinning or annotating an older frame must not displace either of the
    # two most recent thumbnails.
    assert cards.evaluate_all("items => items.map(i => i.dataset.serial)") == [change_serial, latest]
    bundle = read_export(page)
    r = next(r for r in bundle['sessions'][0]['records'] if r.get('text') == 'painted red frame')
    assert r['frameSource'] == 'recording' and r['recordedFrame'] == int(serial)
    assert r['elapsedMs'] == at_pause and r['frame'] < frozen and r['metrics']['frame'] == r['frame']
    assert r['target'] is None and len(r['drawing']['strokes']) == 1
    colors = pixels(base64.b64decode(r['screenshot']['dataUrl'].split(',')[1]))
    assert colors[0][1] > 170 and colors[1][0] > 190
    loc('#timeline-live').click()
    assert game.evaluate('steps') == frozen
    assert pixels(loc('#game-frame').screenshot())[1][2] > 185
    if not lite:
        loc('.journal-row').filter(has_text='painted red frame').locator('.seek-record').click()
        expect(image).to_have_attribute('data-serial', serial)
        loc('#timeline-live').click()
    loc('#pause-button').click()
    game.wait_for_function('n => steps > n', arg=frozen)
    loc('#close-game').click()
    expect(loc('#timeline')).to_be_hidden()
    expect(loc('.tl-key')).to_have_count(0)
    expect(ticks).to_have_count(0)
    expect(loc('#timeline-hint')).to_be_hidden()

    # The DOM-only demo has no canvas. Include the optional frame in a changes
    # request and verify the approval still refers to the exact original bytes.
    loc('#file-input').set_input_files(APPROVAL_DEMO)
    expect(loc('#timeline-play')).to_be_enabled()
    game = live_frame(page)
    game.locator('#collect').click()
    expect(loc('.tl-key[data-kind="操作"]').first).to_be_visible()
    loc('.tl-key').first.click()
    expect(image).to_be_visible()
    shown = image.get_attribute('data-serial')
    loc('[data-work=packages]').click()
    loc('#pkg-check').click()
    expect(loc('#pkg-replay-reference')).to_be_visible()
    expect(loc('#pkg-include-replay')).not_to_be_checked()
    loc('#pkg-include-replay').check()
    loc('#pkg-scene-note').fill('layout')
    loc('#pkg-param-note').fill('points')
    loc('#pkg-reviewer').fill('local test')
    with page.expect_download() as saved:
        loc('#pkg-approval [value=changes]').click()
    report = json.loads(Path(saved.value.path()).read_text(encoding='utf8'))
    assert report['html_sha256'] == hashlib.sha256(APPROVAL_DEMO.read_bytes()).hexdigest()
    ref = report['preview_reference']
    assert ref['recorded_frame'] == int(shown)
    dom = Image.open(io.BytesIO(base64.b64decode(ref['image'].split(',')[1]))).convert('RGB')
    assert dom.getpixel((4,4))[0] > 200 and dom.getextrema()[0][0] < 65
    assert game.locator('#score').inner_text() == '2'
    for w in [320,390,800,900,1200,1440]:
        page.set_viewport_size({'width':w, 'height':844})
        page.wait_for_timeout(70)
        assert loc('#timeline').evaluate('t=>t.scrollWidth<=t.clientWidth+1'), w
        assert loc('#timeline-keys').evaluate('t=>t.scrollWidth<=t.clientWidth+1'), w
        assert cards.count() == 2
        expect(loc('#timeline-restore')).to_be_visible()
        assert loc('#timeline-rewind').evaluate('t=>t.scrollHeight<=t.clientHeight+1'), w
        assert loc('.tl-key').first.bounding_box()['y'] >= slider.bounding_box()['y']
    assert not errors, errors
    page.close()
    return {'recordedPauseMs':at_pause, 'pastFrame':int(serial), 'liveFrame':frozen,
            'pauseMarker':True,'changeDetected':True,'preview':True,'layerPixels':colors,
            'pastInk':True,'domApproval':True,'noHorizontalOverflow':True,'pageErrors':errors,
            'recentCards':2,'historicalMarkers':True,'keyStep':True,'focusHint':True,
            'hoverAndClickAgree':True}


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        try:
            print(json.dumps({'full':verify(browser,WORKBENCH,False),
                              'lite':verify(browser,WORKBENCH.with_name('playable-workbench-lite.html'),True)}))
        finally:
            browser.close()

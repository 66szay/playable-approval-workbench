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
    page.goto(html.as_uri())
    loc = page.locator
    loc('#file-input').set_input_files({'name': 'timeline.html', 'mimeType': 'text/html', 'buffer': GAME})
    expect(loc('#timeline-play')).to_be_enabled()
    if not lite:
        expect(loc('#journal-panel #timeline')).to_be_visible()
    game = live_frame(page)
    image = loc('#timeline-image')
    slider = loc('#timeline-seek')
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
    change.hover()
    expect(loc('#timeline-hint')).to_be_visible()
    expect(loc('#timeline-hint span')).to_contain_text('#' + change.get_attribute('data-serial'))
    hint = loc('#timeline-hint img')
    hint.evaluate('image => image.decode()')
    preview = pixels(hint.screenshot())
    assert preview[1][2] > 185, (html.name, preview, loc('#timeline-keys').inner_text())
    expect(image).to_be_hidden()
    # Return to a genuine past pause. The blue game must stay frozen behind red.
    pause.click()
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
    expect(loc('.tl-key[data-kind="已标记"]')).to_be_visible()
    loc('#brush-button').click()
    ink = loc('#brush-layer')
    box = ink.bounding_box()
    page.mouse.move(box['x'] + box['width'] * .2, box['y'] + box['height'] * .3)
    page.mouse.down()
    page.mouse.move(box['x'] + box['width'] * .7, box['y'] + box['height'] * .4, steps=6)
    page.mouse.up()
    loc('#note-text').fill('painted red frame')
    loc('#brush-save').click()
    expect(loc('.tl-key[data-kind="批注"]')).to_be_visible()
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
        assert loc('.tl-key').first.bounding_box()['y'] >= slider.bounding_box()['y']
    assert not errors, errors
    page.close()
    return {'recordedPauseMs':at_pause, 'pastFrame':int(serial), 'liveFrame':frozen,
            'pauseMarker':True,'changeDetected':True,'preview':True,'layerPixels':colors,
            'pastInk':True,'domApproval':True,'noHorizontalOverflow':True,'pageErrors':errors}


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        try:
            print(json.dumps({'full':verify(browser,WORKBENCH,False),
                              'lite':verify(browser,WORKBENCH.with_name('playable-workbench-lite.html'),True)}))
        finally:
            browser.close()

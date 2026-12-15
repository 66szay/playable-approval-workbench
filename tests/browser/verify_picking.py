"""Pause-to-pick, touch multi-select and inferred Canvas 2D items in offline Chrome."""
import argparse
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from review_test_support import APPROVAL_DEMO, WORKBENCH, live_frame, read_export


DOM = b"""<!doctype html><style>
body {margin:0} button {position:absolute;top:35%;width:20%;height:18%}
#a {left:8%} #b {left:40%} #c {left:72%}
</style><button id=a>A</button><button id=b>B</button><button id=c>C</button>
<script>window.hits=0; window.addEventListener('pointerdown',()=>hits++);</script>"""

CANVAS = b"""<!doctype html><style>body {margin:0} canvas {width:100vw;height:100vh}</style>
<canvas id="board" width=600 height=900></canvas>
<script>
const ctx = board.getContext('2d'), icon = document.createElement('canvas');
icon.width = icon.height = 20;
icon.getContext('2d').fillRect(0, 0, 20, 20);
function render(){
  ctx.clearRect(0,0,600,900);
  ctx.fillStyle='#ffffff'; ctx.fillRect(0,0,600,900);
  ctx.save(); ctx.translate(60,90); ctx.scale(2,2);
  ctx.fillStyle='#ffaa00'; ctx.fillRect(0,0,60,90);
  ctx.fillRect(0,0,60,90);
  ctx.restore();
  ctx.beginPath(); ctx.arc(450,180,60,0,2*Math.PI); ctx.fill();
  ctx.drawImage(icon,0,0,20,20,60,540,120,180);
  ctx.font='40px sans-serif'; ctx.fillText('Score',360,640);
  requestAnimationFrame(render);
}
render();
</script>"""


def load(page, name, game):
    page.locator('#file-input').set_input_files({'name': name, 'mimeType': 'text/html', 'buffer': game})
    expect(page.locator('#file-name')).to_have_text(name)
    expect(page.locator('#pause-button')).to_be_enabled()
    return live_frame(page)


def pause(page):
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    expect(page.locator('#pick-button')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('button[data-tool=hand]')).to_have_attribute('aria-pressed', 'true')


def verify(page):
    chosen = page.locator('#object-name')
    pick = page.locator('#pick-button')
    multiple = page.locator('#pick-multiple')
    selected = page.locator('.tree-item[aria-pressed=true]')
    frame = load(page, 'dom.html', DOM)
    frame.locator('#a').click()
    pause(page)
    frame.locator('#a').click()
    expect(chosen).to_have_text('button#a')
    expect(pick).to_have_attribute('aria-pressed', 'true')
    frame.locator('#b').click(modifiers=['Control'])
    frame.locator('#c').click(modifiers=['Shift'])
    expect(chosen).to_have_text('已选 3 个对象')
    frame.locator('#c').click(modifiers=['Meta'])
    expect(chosen).to_have_text('已选 2 个对象')
    expect(page.locator('.selection-peer')).to_have_count(1)
    frame.locator('#b').click()
    expect(chosen).to_have_text('button#b')
    page.locator('button[data-tool=move]').click()
    expect(pick).to_have_attribute('aria-pressed', 'false')
    expect(page.locator('.rv-handle[data-tool=move][data-axis=x]')).to_be_visible()
    multiple.click()
    expect(page.locator('#multi-select')).to_have_attribute('aria-pressed', 'true')
    expect(pick).to_have_attribute('aria-pressed', 'true')
    frame.locator('#a').tap()
    expect(chosen).to_have_text('已选 2 个对象')
    frame.locator('#b').tap()
    expect(chosen).to_have_text('button#a')
    assert frame.evaluate('hits') == 1
    page.locator('#pause-button').click()
    expect(pick).to_have_attribute('aria-pressed', 'false')
    frame.locator('#b').click()
    assert frame.evaluate('hits') == 2

    frame = load(page, 'scene.html', APPROVAL_DEMO.read_bytes())
    expect(page.locator('#adapter-label')).to_have_text('custom')
    expect(multiple).to_have_attribute('aria-pressed', 'false')
    pause(page)
    frame.locator('#collect').click()
    expect(chosen).to_have_text('积分领取按钮')
    page.locator('#multi-select').click()
    frame.locator('#score').tap()
    expect(selected).to_have_count(2)
    expect(page.locator('#apply-transform')).to_be_enabled()
    expect(frame.locator('#score')).to_have_text('0')
    page.locator('#brush-button').click()
    expect(pick).to_have_attribute('aria-pressed', 'false')
    expect(page.locator('#brush-layer')).to_be_visible()
    expect(selected).to_have_count(2)
    page.locator('#brush-button').click()
    expect(pick).to_have_attribute('aria-pressed', 'true')

    frame = load(page, 'canvas.html', CANVAS)
    frame.wait_for_selector('#board')
    pause(page)
    draws = page.locator('.tree-item[data-node-id^="draw:"]')
    expect(draws).to_have_count(4)
    box = frame.locator('#board').bounding_box()

    def click(u, v):
        page.mouse.click(box['x'] + box['width'] * u, box['y'] + box['height'] * v)

    click(.2, .2)
    expect(chosen).to_contain_text('矩形')
    outline = page.locator('#selection-box').bounding_box()
    assert abs(outline['x'] - (box['x'] + .1*box['width'])) < 1, outline
    assert abs(outline['height'] - .2*box['height']) < 1, outline
    expect(page.locator('#apply-transform')).to_be_disabled()
    expect(page.locator('button[data-tool=move]')).to_be_disabled()
    expect(page.locator('.tree-row.primary-selection .tree-visibility')).to_be_disabled()
    page.locator('.tree-row').filter(has_text='canvas#board').locator('.tree-visibility').click()
    expect(page.locator('#selection-box')).to_be_hidden()
    page.locator('#undo-transform').click()
    expect(page.locator('#selection-box')).to_be_visible()
    multiple.click()
    click(.75, .2)
    click(.2, .7)
    click(.67, .69)
    expect(chosen).to_have_text('已选 4 个对象')
    expect(page.locator('.selection-peer')).to_have_count(3)
    page.locator('#note-text').fill('selected draws')
    page.locator('#add-note').click()
    notes = read_export(page)['sessions'][0]['records']
    targets = next(r['targets'] for r in notes if r['kind'] == 'annotation')
    assert {t['components'][1] for t in targets} == {'fillRect', 'fill', 'drawImage', 'fillText'}
    assert all(t['bounds']['w'] > 0 and t['transform'] is None for t in targets)
    page.locator('#pause-button').click()
    expect(draws).to_have_count(0)
    expect(page.locator('#clear-selection')).to_be_disabled()
    page.set_viewport_size({'width': 390, 'height': 844})
    expect(multiple).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')

    frame = load(page, 'mobile.html', DOM)
    expect(page.locator('#timeline-prev')).to_be_enabled()
    page.locator('#timeline-prev').tap()
    expect(page.locator('#timeline-screen')).to_be_visible()
    expect(page.locator('#pick-multiple')).to_have_attribute('inert', '')
    page.locator('#brush-button').tap()
    expect(page.locator('#brush-layer')).to_be_visible()
    page.locator('#timeline-live').tap()
    expect(page.locator('#brush-layer')).to_be_hidden()
    expect(pick).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#pause-label')).to_have_text('继续')
    page.locator('#pause-button').tap()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    multiple.tap()
    expect(pick).to_have_attribute('aria-pressed', 'true')
    frame.locator('#a').tap()
    frame.locator('#c').tap()
    expect(chosen).to_have_text('已选 2 个对象')
    assert frame.evaluate('hits') == 0
    return {'domPausePick': True, 'modifierAndTouch': True, 'manifestTargets': 2,
            'canvasTargets': len(targets), 'clearedOnResume': True, 'brushIsolated': True,
            'mobileMultiPick': True, 'timelineReturnPick': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        page = browser.new_page(viewport={'width': 1440, 'height': 960}, offline=True, has_touch=True)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(args.html.resolve().as_uri())
        result = verify(page)
        assert not errors, errors
        print(json.dumps({**result, 'offline': True, 'browser': browser.version}))
        browser.close()

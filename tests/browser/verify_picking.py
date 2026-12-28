"""Hover previews, pause-to-pick, touch multi-select and Canvas 2D items in offline Chrome."""
import argparse
import hashlib
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from review_test_support import APPROVAL_DEMO, WORKBENCH, live_frame, read_export


DOM = b"""<!doctype html><style>
body {margin:0} button {position:absolute;top:35%;width:20%;height:18%}
#a {left:8%} #b {left:40%} #c {left:72%}
#edge {top:0;right:0;width:10%;height:8%}
</style><button id=a>A</button><button id=b>B</button><button id=c>C</button>
<button id=edge data-review-name="Long name at the top right corner of the viewport">D</button>
<script>window.hits=0; window.addEventListener('pointerdown',()=>hits++);</script>"""

STACK = b"""<!doctype html><style>
body {margin:0} main {position:absolute;inset:10%}
button {position:absolute;inset:15%;background:tomato}
#back {z-index:1} #middle {z-index:2} #front {z-index:3}
#hidden {display:none}
</style><main><button id=front>Front</button><button id=back>Back</button>
<button id=middle>Middle</button><button id=hidden>Hidden</button></main>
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
    select = page.locator('button[data-tool=hand]')
    expect(select).to_have_count(1)
    expect(select).to_have_attribute('id', 'pick-button')
    expect(select).to_have_attribute('aria-keyshortcuts', 'Q')
    expect(select).to_have_attribute('aria-pressed', 'true')


def through_layers(page):
    loc = page.locator
    bottom = loc('#pick-bottom')
    frame = load(page, 'layers.html', STACK)
    expect(bottom).to_have_attribute('aria-pressed', 'false')
    expect(loc('#timeline-prev')).to_be_enabled()
    # Toggling from gameplay also enters selection. None of the underlying
    # buttons may see a pointer event, even if their covering layer is skipped.
    bottom.tap()
    expect(bottom).to_have_attribute('aria-pressed', 'true')
    expect(loc('#pick-button')).to_have_attribute('aria-pressed', 'true')
    front = frame.locator('#front')
    front.hover()
    live_preview = loc('#viewport-preview > .pick-preview')
    expect(live_preview).to_have_text('button#back')
    back = live_preview.get_attribute('data-node-id')
    front.tap()
    expect(loc('#object-name')).to_have_text('button#back')
    expect(loc('.tree-item[aria-pressed=true]')).to_have_attribute('data-node-id', back)
    loc('#note-text').fill('covered object')
    loc('#add-note').click()
    records = read_export(page)['sessions'][0]['records']
    assert next(r for r in records if r['kind'] == 'annotation')['target']['id'] == back
    bottom.click()
    front.click()
    expect(loc('#object-name')).to_have_text('button#front')
    # Alt also gives access to the containing group, excluded from bottom picks.
    for name in ['button#middle', 'button#back', 'main', 'button#front']:
        front.click(modifiers=['Alt'])
        expect(loc('#object-name')).to_have_text(name)
    bottom.click()
    front.click(modifiers=['Control'])
    expect(loc('#object-name')).to_have_text('已选 2 个对象')
    expect(loc('#object-path')).to_contain_text('button#back')
    loc('#pause-button').click()
    expect(bottom).to_have_attribute('aria-pressed', 'false')
    loc('#timeline-prev').click()
    expect(loc('#timeline-screen')).to_have_attribute('data-picking', '')
    image = loc('#timeline-image')
    image.click()
    expect(loc('#history-name')).to_have_text('button#front')
    image.click(modifiers=['Alt'])
    expect(loc('#history-name')).to_have_text('button#middle')
    bottom.tap()
    image.hover()
    expect(loc('#timeline-screen .pick-preview')).to_have_text('button#back')
    image.tap()
    expect(loc('#history-name')).to_have_text('button#back')
    expect(loc('.history-box.primary-box')).to_have_attribute('data-node-id', back)
    bottom.click()
    image.click()
    expect(loc('#history-name')).to_have_text('button#front')
    loc('#timeline-live').click()
    expect(bottom).to_have_attribute('aria-pressed', 'false')
    assert frame.evaluate('hits') == 0


def verify(page):
    chosen = page.locator('#object-name')
    pick = page.locator('#pick-button')
    multiple = page.locator('#pick-multiple')
    selected = page.locator('.tree-item[aria-pressed=true]')
    preview = page.locator('#viewport-preview > .pick-preview')
    border = preview.locator('.pick-preview-box')
    label = preview.locator('.pick-preview-label')
    frame = load(page, 'dom.html', DOM)
    # The controls can be enabled while the first iframe is still loading.
    frame.wait_for_function("document.readyState === 'complete' && window.hits === 0")
    # Allow the host to lay out the first tree and present the iframe hit region
    # before passing the first real pointer press across the iframe boundary.
    page.wait_for_function("Number(document.querySelector('#timeline-seek').max) > 160")
    frame.locator('#a').click()
    assert frame.evaluate('hits') == 1
    pause(page)
    frame.locator('#edge').hover()
    expect(label).to_contain_text('Long name')
    expect(label).to_be_visible()
    screen = page.locator('#game-frame').bounding_box()
    tag = label.bounding_box()
    for axis, size in [('x', 'width'), ('y', 'height')]:
        assert screen[axis] - 1 <= tag[axis] <= screen[axis] + screen[size] - tag[size] + 1, (screen, tag)
    frame.locator('#a').hover()
    expect(label).to_have_text('button#a')
    expect(border).to_be_visible()
    expect(border).to_have_css('border-top-style', 'dashed')
    expect(preview).to_have_css('pointer-events', 'none')
    target, hovered = frame.locator('#a').bounding_box(), border.bounding_box()
    assert all(abs(target[k] - hovered[k]) < 1.5 for k in target), (target, hovered)
    expect(selected).to_have_count(0)
    expect(page.locator('#selection-box')).to_be_hidden()
    first_id = preview.get_attribute('data-node-id')
    frame.locator('#a').click()
    expect(chosen).to_have_text('button#a')
    expect(selected).to_have_attribute('data-node-id', first_id)
    expect(pick).to_have_attribute('aria-pressed', 'true')
    # Overlap A and B: the same topmost element should win on hover and click.
    frame.evaluate("b.style.left='15%'")
    page.mouse.move(target['x'] + target['width'] * .85, target['y'] + target['height'] * .5)
    expect(label).to_have_text('button#b')
    second_id = preview.get_attribute('data-node-id')
    expect(page.locator('#selection-box')).to_be_visible()
    expect(page.locator('#selection-label')).to_be_hidden()
    page.mouse.click(target['x'] + target['width'] * .85, target['y'] + target['height'] * .5)
    expect(selected).to_have_attribute('data-node-id', second_id)
    frame.evaluate("b.style.left=''")
    frame.locator('#a').click()
    expect(chosen).to_have_text('button#a')
    frame.locator('#b').hover()
    expect(label).to_have_text('button#b')
    expect(preview).to_be_visible()
    expect(chosen).to_have_text('button#a')
    expect(selected).to_have_count(1)
    page.mouse.move(1, 1)
    expect(preview).to_be_hidden()
    expect(page.locator('#selection-box')).to_be_visible()
    expect(page.locator('#selection-label')).to_be_visible()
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
    frame.locator('#a').hover()
    expect(preview).to_be_hidden()
    multiple.click()
    expect(page.locator('#multi-select')).to_have_attribute('aria-pressed', 'true')
    expect(pick).to_have_attribute('aria-pressed', 'true')
    frame.locator('#a').tap()
    expect(chosen).to_have_text('已选 2 个对象')
    frame.locator('#b').tap()
    expect(chosen).to_have_text('button#a')
    expect(preview).to_be_hidden()
    assert frame.evaluate('hits') == 1
    # Resume without leaving the hovered target first.
    frame.locator('#c').hover()
    expect(label).to_have_text('button#c')
    expect(preview).to_be_visible()
    page.keyboard.press('p')
    expect(pick).to_have_attribute('aria-pressed', 'false')
    expect(preview).to_be_hidden()
    frame.locator('#b').click()
    assert frame.evaluate('hits') == 2

    frame = load(page, 'scene.html', APPROVAL_DEMO.read_bytes())
    expect(page.locator('#adapter-label')).to_have_text('custom')
    expect(multiple).to_have_attribute('aria-pressed', 'false')
    pause(page)
    frame.locator('#collect').hover()
    expect(label).to_have_text('积分领取按钮')
    expect(preview).to_be_visible()
    expect(selected).to_have_count(0)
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
    page.locator('#brush-layer').hover()
    expect(preview).to_be_hidden()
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

    page.mouse.move(box['x'] + box['width'] * .2, box['y'] + box['height'] * .2)
    expect(label).to_contain_text('矩形')
    expect(border).to_be_visible()
    draw_id = preview.get_attribute('data-node-id')
    hovered = border.bounding_box()
    click(.2, .2)
    expect(chosen).to_contain_text('矩形')
    expect(selected).to_have_attribute('data-node-id', draw_id)
    outline = page.locator('#selection-box').bounding_box()
    assert all(abs(hovered[k] - outline[k]) < 1.5 for k in outline), (hovered, outline)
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
    # Viewport and hierarchy share the historical selection, while the live
    # game remains paused and receives neither touch input nor selection edits.
    expect(page.locator('#hierarchy-panel')).not_to_have_attribute('inert', '')
    expect(page.locator('#tree-heading')).to_contain_text('历史')
    expect(page.locator('#viewport-preview')).to_have_attribute('inert', '')
    expect(pick).to_have_attribute('aria-pressed', 'true')
    image = page.locator('#timeline-image')
    expect(page.locator('#timeline-screen')).to_have_attribute('data-picking', '')
    multiple.tap()
    expect(multiple).to_have_attribute('aria-pressed', 'true')
    rect = image.bounding_box()
    for u in (.18, .82):
        image.tap(position={'x':rect['width']*u, 'y':rect['height']*.44})
    expect(page.locator('.history-box')).to_have_count(2)
    expect(page.locator('#history-name')).to_have_text('button#c')
    expect(selected).to_have_count(2)
    expect(selected.locator(':scope > span:last-child')).to_have_text(['button#a', 'button#c'])
    page.locator('.tree-item').filter(has_text='button#b').tap()
    expect(selected).to_have_count(3)
    expect(page.locator('.history-box')).to_have_count(3)
    expect(page.locator('#history-name')).to_have_text('button#b')
    assert frame.evaluate('hits') == 0
    page.locator('#brush-button').tap()
    expect(page.locator('#brush-layer')).to_be_visible()
    page.locator('#timeline-live').tap()
    expect(page.locator('.history-box')).to_have_count(0)
    expect(page.locator('#tree-heading')).not_to_contain_text('历史')
    expect(selected).to_have_count(0)
    expect(multiple).to_have_attribute('aria-pressed', 'false')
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
    page.set_viewport_size({'width': 1440, 'height': 960})
    through_layers(page)
    return {'domPausePick': True, 'hoverPreview': ['dom', 'custom', 'canvas'],
            'throughPick': ['live', 'history', 'touch', 'hover', 'altCycle', 'multi', 'annotation'],
            'modifierAndTouch': True, 'manifestTargets': 2,
            'canvasTargets': len(targets), 'clearedOnResume': True, 'brushIsolated': True,
            'mobileMultiPick': True, 'historyTouchMulti': True, 'timelineReturnPick': True,
            'historyTreeAndViewportSync': True, 'singleQTool': True}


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
        print(json.dumps({**result, 'offline': True, 'browser': browser.version,
                          'sha256': hashlib.sha256(args.html.read_bytes()).hexdigest()}))
        browser.close()

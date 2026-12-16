"""Offline replay of actual Cocos games with mouse or emulated touchscreen gestures."""
import argparse
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import time

from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, live_frame, read_export
from verify_world_camera import difference, drag


RV = """() => {
  const f = cc.director.getScene().getComponentInChildren('RepairTripFlow');
  const c = f.player.sceneCamera;
  return {screen:f.screen, stage:f.stage, energy:f.energy, coins:f.coins, slots:f.slots,
    position:f.player.node.worldPosition,camera:c.node.worldPosition, ortho:c.orthoHeight,
    locked:f.player.controlsLocked};
}"""
CAKE = """() => {
  const {board,queue,phase,placements,completed} = __cakeCounter.snapshot();
  return {board,queue,phase,placements,completed};
}"""


@contextmanager
def hold(page, x, y, end_x, end_y, steps, touch):
    if touch:
        cdp = page.context.new_cdp_session(page)
        try:
            for i in range(steps + 1):
                point = {'x': x+(end_x-x)*i/steps, 'y': y+(end_y-y)*i/steps, 'id': 3}
                cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove' if i else 'touchStart',
                                                      'touchPoints': [point]})
            yield
        finally:
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
            cdp.detach()
    else:
        page.mouse.move(x, y)
        page.mouse.down()
        try:
            page.mouse.move(end_x, end_y, steps=steps)
            yield
        finally:
            page.mouse.up()


def walk(page, sign, touch):
    frame = live_frame(page)
    box = page.locator('#game-frame').bounding_box()
    p = frame.evaluate(RV)['position']
    x, y = box['x'] + box['width'] * .5, box['y'] + box['height'] * .55
    with hold(page, x, y, x + 56 * sign, y, 5, touch):
        frame.wait_for_function("""p => {
          const f = cc.director.getScene().getComponentInChildren('RepairTripFlow');
          const n = f.player.node.worldPosition;
          return Math.hypot(n.x-p.x, n.z-p.z) > .8;
        }""", arg=p)


def place(page, touch):
    frame = live_frame(page)
    frame.wait_for_function("window.__cakeCounter?.snapshot()?.phase==='ready'")
    s = frame.evaluate('__cakeCounter.snapshot()')
    hint = s.get('guide') or s.get('activeGuide') or {'from': 0, 'to': s['board'].index([])}
    start, end = s['queuePoints'][hint['from']], s['boardPoints'][hint['to']]
    box = page.locator('#game-frame').bounding_box()
    with hold(page, box['x']+start['x'], box['y']+start['y'], box['x']+end['x'], box['y']+end['y'], 6, touch):
        pass
    frame.wait_for_function("""old => {
      const s = __cakeCounter.snapshot();
      return s.placements > old && s.phase==='ready';
    }""", arg=s['placements'])


def contacts_at(frame):
    # Avoid borderline rays near tiny moving labels and projected mesh edges.
    points = frame.evaluate("""() => {
      const points=[];
      for (const u of [.42,.5,.6,.3,.72,.15,.85]) for (const v of [.5,.6,.35,.75,.22,.13,.93]) {
        const x = Math.round(u*innerWidth), y = Math.round(v*innerHeight);
        const id = reviewCocos.pick(x,y);
        if (!id || points.some(p=>p.id===id)) continue;
        const node = reviewCocos.inspect(id);
        if (!node?.bounds || ![[-2,-2],[-2,2],[2,2],[2,-2]].every(([dx,dy])=>
            reviewCocos.pick(x+dx,y+dy) === id)) continue;
        points.push({id, name:node.name, path:node.path, x:x/innerWidth, y:y/innerHeight});
        if(points.length===2)return points;
      }
      return points;
    }""")
    assert len(points) == 2, points
    return points


def inspect_history(page, original, state, sample, contacts, out, label):
    loc = page.locator
    picture = loc('#timeline-image')
    original.wait_for_function('cc.director.isPaused()', polling=50)
    before = original.evaluate(state)
    timing = '() => [performance.now(), innerWidth, innerHeight, cc.director.isPaused()]'
    frozen = original.evaluate(timing)
    ids = []
    probe = None
    for contact in contacts:
        rect = picture.bounding_box()
        picture.click(position={'x': rect['width'] * contact['x'], 'y': rect['height'] * contact['y']})
        page.wait_for_function("""() => !document.querySelector('#history-save').hidden ||
            /失败|没有识别/.test(document.querySelector('#history-status').textContent)""", timeout=65000)
        expect(loc('#history-status')).to_contain_text('已核对重演画面')
        expect(loc('#history-name')).to_have_text(contact['name'])
        expect(loc('#history-path')).to_have_text(contact['path'])
        expect(loc('#history-fields')).to_contain_text('世界位置')
        expect(loc('.history-box')).to_be_visible()
        node_id = loc('.history-box').get_attribute('data-node-id')
        assert node_id and node_id not in ids, (node_id, ids)
        ids.append(node_id)
        if probe is None:
            probe = loc('#replay-candidate').element_handle().content_frame()
            assert probe.evaluate('cc.director.isPaused()')
        else:
            assert loc('#replay-candidate').element_handle().content_frame() == probe
        expect(picture).to_have_attribute('data-serial', str(sample['serial']))
        assert live_frame(page) == original and original.evaluate(state) == before
        assert original.evaluate(timing) == frozen
    if out:
        page.screenshot(path=out / (label + '-history.png'))
    loc('#history-save').click()
    records = read_export(page)['sessions'][0]['records']
    note = next(r for r in reversed(records) if r['kind'] == 'annotation')
    target = note['target']
    assert note['recordedFrame'] == sample['serial'] and note['frame'] == sample['frame']
    assert target['history']['source'] == 'replayed-hit' and target['id'] == ids[-1]
    assert len(target['worldPosition']) == 3 and len(target['transform']['position']) == 3
    assert original.evaluate(state) == before and original.evaluate(timing) == frozen
    return {'names': [c['name'] for c in contacts], 'ids': ids, 'saved': target,
            'reusedProbe': True, 'unchangedLiveGame': True}


def check(page, game, rv, args):
    out = args.out
    state = RV if rv else CAKE
    page.evaluate("""() => {
      window.samples = [];
      window.fail = null;
      addEventListener('message', ({source,data})=>{
        if (data?.type==='rewindFailed') window.fail=data.payload.message;
        if (source!==document.querySelector('#game-frame')?.contentWindow) return;
        if (data.type==='recordedFrame' && data.payload.replay) {
          const {serial, metrics} = data.payload;
          samples.push({serial,ms:metrics.elapsedMs,frame:metrics.frame});
        }
      });
    }""")
    page.locator('#file-input').set_input_files(game.resolve())
    page.wait_for_function("document.querySelector('#adapter-label').textContent==='cocos'", timeout=60000)
    original = live_frame(page)
    if rv:
        original.wait_for_function("cc.director.getScene().getComponentInChildren('RepairTripFlow')?.screen==='camp'")
        if args.edits:
            page.locator('#world-toggle').click()
            page.locator('#edit-main-camera').click()
            lens = page.locator('#lens-value')
            expect(lens).to_be_visible()
            adjusted = round(float(lens.input_value()) * 1.08, 3)
            lens.fill(str(adjusted))
            page.locator('#camera-lens button').click()
            expect(page.locator('#undo-transform')).to_be_enabled()
            assert original.evaluate(RV)['ortho'] == adjusted
            page.locator('#pause-button').click()
            page.locator('#aspect-ratio').select_option('landscape')
            original.wait_for_function('innerWidth>innerHeight')
            page.wait_for_timeout(450)
        walk(page, 1, args.touch)
    else:
        place(page, args.touch)
    count = page.evaluate('samples.length')
    page.wait_for_function('n=>samples.length>n+3', arg=count)
    sample = page.evaluate('samples.at(-1)')
    expected = original.evaluate(state)
    size = original.evaluate('[innerWidth,innerHeight]')
    prior_contacts = contacts_at(original)
    if rv:
        walk(page, -1, args.touch)
        if args.edits:
            page.locator('#aspect-ratio').select_option('portrait')
            original.wait_for_function('innerWidth<innerHeight')
            page.wait_for_timeout(450)
    else:
        place(page, args.touch)
    assert original.evaluate(state) != expected
    slider = page.locator('#timeline-seek')
    slider.evaluate("""(el,t)=>{el.value=t;el.dispatchEvent(new Event('input',{bubbles:true}))}""",sample['ms'])
    picture = page.locator('#timeline-image')
    expect(picture).to_have_attribute('data-serial', str(sample['serial']))
    picture.evaluate('e=>e.decode()')
    recorded = picture.screenshot()
    expect(page.locator('#timeline-restore')).to_be_enabled()
    history = inspect_history(page, original, state, sample, prior_contacts, out, 'rv' if rv else 'cake')
    expect(page.locator('#timeline-restore')).to_be_enabled()
    start = time.monotonic()
    page.locator('#timeline-restore').click()
    page.wait_for_function("!document.body.hasAttribute('data-replay') || window.fail || document.querySelector('#toast').textContent.includes('回溯失败')",timeout=65000)
    elapsed = time.monotonic() - start
    assert not page.evaluate("document.body.hasAttribute('data-replay')"), page.evaluate("window.fail||document.querySelector('#toast').textContent")
    assert original.is_detached()
    expect(page.locator('#replay-candidate')).to_have_count(0)
    current = live_frame(page)
    assert current.evaluate('cc.director.isPaused()')
    assert current.evaluate('[innerWidth,innerHeight]') == size
    expect(page.locator('#pick-button')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#frame-value')).to_have_text(str(sample['frame']))
    actual = current.evaluate(state)
    assert actual == expected, (expected, actual)
    delta = difference(recorded, page.locator('#game-frame').screenshot())
    assert delta < 12, delta
    if out:
        page.screenshot(path=out/('rv.png' if rv else 'cake.png'))
    frozen = current.evaluate('performance.now()')
    contacts = contacts_at(current)
    box = page.locator('#game-frame').bounding_box()
    multi = page.locator('#pick-multiple')
    multi.click()
    expect(multi).to_have_attribute('aria-pressed','true')
    selected = page.locator('.tree-item[aria-pressed=true]')
    for i, contact in enumerate(contacts):
        page.mouse.click(box['x'] + box['width'] * contact['x'],box['y'] + box['height'] * contact['y'])
        expect(selected).to_have_count(i+1)
    expect(page.locator('#object-name')).to_have_text('已选 2 个对象')
    expect(page.locator('#clear-selection')).to_be_enabled()
    expect(page.locator('#selection-box')).to_be_visible()
    expect(page.locator('.selection-peer')).to_be_visible()
    ids = selected.evaluate_all('els=>els.map(el=>el.dataset.nodeId).sort()')
    assert ids == sorted(c['id'] for c in contacts)
    assert current.evaluate(state) == expected
    picked = [c['name'] for c in contacts]
    if out:
        page.screenshot(path=out/('rv-multi.png' if rv else 'cake-multi.png'))
    multi.click()
    page.locator('#clear-selection').click()
    page.locator('#world-toggle').click()
    overlay = page.locator('#world-overlay')
    expect(overlay).to_be_visible()
    drag(page, overlay, 66, 16)
    page.locator('#world-reset').click()
    assert current.evaluate('performance.now()') == frozen
    assert current.evaluate(state) == expected
    page.locator('#pause-button').click()
    expect(overlay).to_be_hidden()
    assert not current.evaluate('cc.director.isPaused()')
    if rv:
        walk(page, -1, args.touch)
    else:
        place(page, args.touch)
    assert current.evaluate(state) != expected
    return {'sample':sample, 'engine':current.evaluate('cc.ENGINE_VERSION'), 'game':game.name,
            'reloadAndReplaySeconds':round(elapsed,2), 'recordedVsLiveRGB':round(delta,3),
            'restoredState':expected, 'viewport':size,'picked':picked,'cameraAndResume':True,
            'historyInspection':history,
            'input':'touch' if args.touch else 'mouse', 'editedLensAndResized':rv and args.edits}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument('--game', type=Path, help='Cocos RV repair standalone HTML')
    parser.add_argument('--cake', type=Path, help='Cocos Bakery standalone HTML')
    parser.add_argument('--edits', action='store_true', help='Edit lens and change aspect ratios on RV')
    parser.add_argument('--touch', action='store_true', help='Emulate touch for gameplay drags')
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    if not (args.game or args.cake):
        parser.error('Provide --game or --cake')
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        flags = ['--enable-unsafe-swiftshader']
        # Recent desktop Chrome can emulate TouchEvent without exposing
        # ontouchstart. Creator uses this feature test to register listeners.
        if args.touch:
            flags.append('--touch-events=enabled')
        browser = pw.chromium.launch(channel='chrome', args=flags)
        results = {'sha256':hashlib.sha256(args.html.read_bytes()).hexdigest(), 'chrome':browser.version}
        for name, fixture in [('rv',args.game),('cake',args.cake)]:
            if not fixture:
                continue
            page = browser.new_page(offline=True,viewport={'width':1500,'height':980},has_touch=args.touch)
            errors = []
            page.on('pageerror', lambda error:errors.append(str(error)))
            # Legacy image mode verifies saved pixels and the isolated replay picker.
            page.goto(args.html.resolve().as_uri() + '#image-replay')
            results[name] = check(page, fixture, name=='rv', args)
            assert not errors, errors
            print(json.dumps(results[name],ensure_ascii=False),flush=True)
            page.close()
        browser.close()
        if args.out:
            (args.out/'verification.json').write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding='utf8')

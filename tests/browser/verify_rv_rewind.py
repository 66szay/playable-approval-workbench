"""Exercise real RV v1.1 inputs and branch from earlier recorded frames in offline Chrome."""
import argparse
import hashlib
import json
import math
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame
from verify_world_camera import difference, drag


# Read gameplay independently of the restore implementation. No stepping, state
# injection, replacement random generator or calls to game actions from the test.
STATE = """() => {
    const f = rv.flow, u = f.ui, lens = f.player.sceneCamera;
    const active = path => u.node.getChildByPath(path).activeInHierarchy;
    const xyz = p => [p.x, p.y, p.z].map(v => +v.toFixed(5));
    return {
        screen: f.screen, stage: f.stage, energy: f.energy, coins: f.coins,
        slots: f.slots, stocks: f.stocks, pool: f.provisionPool, collected: f.collected,
        player: xyz(f.player.node.worldPosition), locked: f.player.controlsLocked,
        camera: [...xyz(lens.node.worldPosition), ...xyz(lens.node.forward), lens.orthoHeight],
        board: active('Board'), guide: active('GuidePage'), introSeen: u.introSeen,
        busy: !!(u.dragging || u.settling || u.flights.size || u.pointer !== null)
    };
}"""


def state(page):
    return live_frame(page).evaluate(STATE)


def shot(page, out, name):
    if out:
        page.screenshot(path=out / (name + '.png'))


def point(page, path):
    # Project the game's 720 x 1280 reference layout through the current iframe scale.
    x, y = live_frame(page).evaluate("""path => {
        const node = rv.flow.ui.node.getChildByPath(path);
        if (!node.activeInHierarchy) throw Error('Hidden RV control ' + path);
        const pos = node.worldPosition, s = Math.min(innerWidth / 720, innerHeight / 1280);
        return [.5 + (pos.x - 360) * s / innerWidth, .5 - (pos.y - 640) * s / innerHeight];
    }""", path)
    assert 0 < x < 1 and 0 < y < 1, (path, x, y)
    box = page.locator('#game-frame').bounding_box()
    return box['x'] + x * box['width'], box['y'] + y * box['height']


def walk(page, direction):
    origin = state(page)['player']
    box = page.locator('#game-frame').bounding_box()
    x, y = box['x'] + .5 * box['width'], box['y'] + .56 * box['height']
    page.mouse.move(x, y)
    page.mouse.down()
    try:
        page.mouse.move(x + direction * 56, y, steps=3)
        live_frame(page).wait_for_function("""p => {
            const a = rv.flow.player.node.worldPosition;
            return Math.hypot(a.x - p[0], a.z - p[2]) > .8;
        }""", arg=origin)
    finally:
        page.mouse.up()
    return state(page)['player']


def dispense(page):
    before = state(page)
    page.mouse.click(*point(page, 'Board/Dispense'))
    live_frame(page).wait_for_function('n => rv.flow.energy === n && !rv.flow.ui.flights.size',
                                       arg=before['energy'] - 1)
    after = state(page)
    assert len(after['pool']) == len(before['pool']) - 1
    assert after['slots'].count(-1) == before['slots'].count(-1) - 1
    return after


def merge(page, source, destination):
    before = state(page)
    assert before['slots'][source] == before['slots'][destination] == 0
    start = point(page, 'Board/Grid/Slot' + str(source))
    end = point(page, 'Board/Grid/Slot' + str(destination))
    page.mouse.move(*start)
    page.mouse.down()
    page.mouse.move(*end, steps=6)
    page.mouse.up()
    live_frame(page).wait_for_function('() => rv.flow.coins === 1 && !rv.flow.ui.settling')
    after = state(page)
    assert after['slots'][source] == -1 and after['slots'][destination] == 1
    assert after['energy'] == before['energy']
    return after


def remember(page):
    # Use ordinary running samples, not only the special end-of-pause markers.
    count = page.evaluate('samples.length')
    page.wait_for_function('n => samples.length >= n + 3', arg=count)
    sample = page.evaluate('samples.at(-1)')
    sample['state'] = state(page)
    assert not sample['state']['busy'], sample
    return sample


def record_route(page, game):
    page.evaluate("""() => {
        window.samples = [];
        addEventListener('message', ({source, data}) => {
            if (source !== document.querySelector('#game-frame')?.contentWindow) return;
            if (data?.type === 'metrics') window.lastMetrics = data.payload;
            if (data?.type !== 'recordedFrame') return;
            const {serial, metrics, canRestore} = data.payload;
            samples.push({serial, frame: metrics.frame, ms: metrics.elapsedMs, canRestore});
        });
    }""")
    page.locator('#file-input').set_input_files(game)
    expect(page.locator('#world-toggle')).to_be_enabled(timeout=30000)
    frame = live_frame(page)
    frame.evaluate('rv.mediaReady')
    frame.wait_for_function("rv.flow.screen === 'camp'")
    camp = remember(page)
    assert camp['state']['energy'] == 50 and camp['state']['coins'] == 0
    walk(page, 1)
    page.mouse.click(*point(page, 'CampBag'))
    frame.wait_for_function("""() => {
        const f = rv.flow, u = f.ui;
        return f.screen === 'bag' && !u.node.getChildByPath('GuidePage').activeInHierarchy &&
            u.node.getChildByPath('Board').activeInHierarchy && u.modal.fraction === 1 && !u.flights.size;
    }""")
    bag = remember(page)
    assert bag['state']['locked'] and math.dist(camp['state']['player'], bag['state']['player']) > .7
    dispense(page)
    parts = remember(page)
    # Use the visible historical board to locate the controls. The live
    # board will have closed by the time the reviewer selects the objects.
    box = page.locator('#game-frame').bounding_box()
    parts['controls'] = []
    for path in ('Board/Dispense', 'Board/Close'):
        x, y = point(page, path)
        parts['controls'].append([(x - box['x']) / box['width'], (y - box['y']) / box['height']])
    assert parts['state']['energy'] == 49 and len(parts['state']['pool']) == 9
    merge(page, 11, 13)
    page.mouse.click(*point(page, 'Board/Close'))
    frame.wait_for_function("rv.flow.screen === 'camp' && !rv.flow.ui.modal.fraction")
    future = remember(page)
    assert future['state']['coins'] == 1 and not future['state']['board']
    return {'camp': camp, 'bag': bag, 'parts': parts, 'future': future}


def restore(page, target, out=None):
    assert target.get('canRestore'), target
    before = state(page)
    seek = page.locator('#timeline-seek')
    assert int(seek.get_attribute('max')) > target['ms']
    seek.evaluate("""(slider, ms) => {
        slider.value = ms;
        slider.dispatchEvent(new Event('input', {bubbles: true}));
    }""", target['ms'])
    image = page.locator('#timeline-image')
    expect(image).to_be_visible()
    expect(image).to_have_attribute('data-serial', str(target['serial']))
    expect(page.locator('#status-dot')).to_have_attribute('data-state', 'paused')
    expect(image).to_have_attribute('data-ready','true',timeout=15000)
    expect(page.locator('#timeline-screen')).to_have_attribute('data-method','native')
    assert state(page) == target['state']
    recorded = image.screenshot()
    if 'controls' in target:
        box = image.bounding_box()
        for (u, v), expected_id in zip(target['controls'], ['camp-dispense', 'camp-close']):
            page.mouse.click(box['x'] + u * box['width'], box['y'] + v * box['height'])
            expect(page.locator('.history-box')).to_have_attribute('data-node-id', expected_id)
            assert state(page) == target['state'] and not before['board']
            expect(page.locator('#replay-candidate')).to_have_count(0)
    shot(page, out, '01-recorded')
    page.locator('#timeline-live').click()
    live_frame(page).wait_for_function('() => rv.flow.screen === '+json.dumps(before['screen']), polling=20)
    assert state(page)==before
    seek.evaluate("(el,ms)=>{el.value=ms;el.dispatchEvent(new Event('input'))}",target['ms'])
    expect(image).to_have_attribute('data-ready','true')
    page.locator('#timeline-restore').click()
    expect(page.locator('body[data-replay]')).to_have_count(0, timeout=30000)
    expect(page.locator('#pause-label')).to_have_text('继续')
    expect(page.locator('#frame-value')).to_have_text(str(target['frame']))
    expect(seek).to_have_attribute('max', str(target['ms']))
    expect(image).to_be_hidden()
    expect(page.locator('#world-overlay')).to_be_hidden()
    expect(page.locator('#pick-button')).to_have_attribute('aria-pressed', 'true')
    metrics = page.evaluate('lastMetrics')
    assert metrics['frame'] == target['frame'] and abs(metrics['elapsedMs'] - target['ms']) < 10, metrics
    actual = state(page)
    assert actual == target['state'], (target, actual)
    now = live_frame(page).evaluate('performance.now()')
    page.wait_for_timeout(260)
    assert live_frame(page).evaluate('performance.now()') == now
    assert state(page) == actual
    delta = difference(recorded, page.locator('#game-frame').screenshot())
    assert delta < 12, ('Restored pixels differ from the selected recording', delta)
    return round(delta, 2)


def pick(page, out):
    before = state(page)
    selected = page.locator('.tree-item[aria-pressed=true]')
    page.mouse.click(*point(page, 'Board/Dispense'))
    expect(selected).to_have_count(1)
    expect(selected).to_have_attribute('data-node-id', 'camp-dispense')
    multi = page.locator('#pick-multiple')
    multi.click()
    expect(multi).to_have_attribute('aria-pressed', 'true')
    page.mouse.click(*point(page, 'Board/Close'))
    expect(selected).to_have_count(2)
    ids = selected.evaluate_all('items => items.map(el => el.dataset.nodeId).sort()')
    assert ids == ['camp-close', 'camp-dispense'], ids
    expect(page.locator('.selection-peer')).to_be_visible()
    expect(page.locator('#selection-box')).to_be_visible()
    assert state(page) == before, 'Inspection dispensed a provision or closed the bag'
    shot(page, out, '02-restored-multiselect')
    multi.click()
    page.locator('#clear-selection').click()
    return ids


def camera(page, out):
    before = state(page)
    time = live_frame(page).evaluate('performance.now()')
    overlay = page.locator('#world-overlay')
    page.locator('#world-toggle').click()
    expect(overlay).to_be_visible()
    picture = page.locator('#game-frame')
    initial = picture.screenshot()
    drag(page, overlay, 82, 14)
    page.locator('#world-nearer').click()
    delta = difference(initial, picture.screenshot())
    assert delta > 3, ('Observer camera did not move', delta)
    assert state(page) == before
    shot(page, out, '05-restored-camera')
    page.locator('#world-reset').click()
    assert difference(initial, picture.screenshot()) < 2
    assert live_frame(page).evaluate('performance.now()') == time
    return round(delta, 2)


def resume(page, key=True):
    before = int(page.locator('#frame-value').inner_text())
    if key:
        page.keyboard.press('p')
    else:
        page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    expect(page.locator('#world-overlay')).to_be_hidden()
    page.wait_for_function("n => Number(document.getElementById('frame-value').textContent) > n",
                           arg=before)


def verify(page, game, out):
    points = record_route(page, game)
    delta = {'parts': restore(page, points['parts'], out)}
    ids = pick(page, out)
    resume(page)
    # A new continuation places the upgraded tool in the other cell.
    reverse = merge(page, 13, 11)
    assert reverse['slots'] != points['future']['state']['slots']
    shot(page, out, '03-new-merge')
    delta['bag'] = restore(page, points['bag'])
    shot(page, out, '04-restored-bag')
    resume(page, key=False)
    dispense(page)
    twice = dispense(page)
    assert twice['energy'] == 48 and len(twice['pool']) == 8
    delta['camp'] = restore(page, points['camp'])
    observer = camera(page, out)
    resume(page)
    player = walk(page, -1)
    assert math.dist(player, points['bag']['state']['player']) > 1
    shot(page, out, '06-continued')
    old = live_frame(page)
    page.locator('#restart-button').click()
    expect(page.locator('#world-toggle')).to_be_enabled(timeout=30000)
    assert old.is_detached()
    expect(page.locator('#timeline-marks option')).to_have_count(1)
    fresh = state(page)
    for key in ('energy', 'coins', 'slots', 'pool', 'player', 'introSeen'):
        assert fresh[key] == points['camp']['state'][key], (key, fresh)
    page.locator('#close-game').click()
    expect(page.locator('#game-frame')).to_have_count(0)
    expect(page.locator('#stage-empty')).to_be_visible()
    expect(page.locator('#timeline')).to_be_hidden()
    expect(page.locator('#timeline-seek')).to_be_disabled()
    return {'samples': points, 'meanRGBDifference': delta, 'picked': ids,
            'observerDifference': observer, 'pausedWithPicking': True, 'restartAndClose': True,
            'newBranch': {'reversedMerge': reverse['slots'], 'dispensedEnergy': twice['energy'],
                          'walkedTo': player}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument('--game', type=Path, required=True, help='Standalone daytime RV HTML v1.1')
    parser.add_argument('--out', type=Path, help='Save verification.json and workbench screenshots')
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    game = args.game.resolve()
    digest = hashlib.sha256(game.read_bytes()).hexdigest()
    workbench = hashlib.sha256(args.html.read_bytes()).hexdigest()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 960})
        page.set_default_timeout(15000)
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        try:
            page.goto(args.html.resolve().as_uri())
            report = verify(page, game, args.out)
            assert hashlib.sha256(game.read_bytes()).hexdigest() == digest
            assert not errors, errors
            report.update(offline=True, browser=browser.version, pageErrors=errors, gameSha256=digest,
                          workbenchSha256=workbench)
            if args.out:
                (args.out / 'verification.json').write_text(
                    json.dumps(report, indent=2, ensure_ascii=False) + '\n', encoding='utf8')
            print(json.dumps(report, ensure_ascii=False))
        finally:
            browser.close()

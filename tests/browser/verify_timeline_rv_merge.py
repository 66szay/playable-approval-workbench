"""Replay the daytime RV backpack after merging, closing, and destroying the merge effects."""
import argparse
import base64
import hashlib
import io
import json
import statistics
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame, read_export
from verify_cocos_replay import RV, hold
from verify_world_camera import difference

FLOW = "cc.director.getScene().getComponentInChildren('RepairTripFlow')"
CLOCK = "() => [performance.now(), cc.director.getTotalFrames(), cc.director.isPaused()]"
MONITOR = """() => {
    window.samples = [];
    window.requests = [];
    window.replayCalls = [];
    addEventListener('message', ({source, data}) => {
        if (/^(replayPlan|replayProgress|rewindReady|rewindFailed)$/.test(data?.type))
            replayCalls.push(data.type);
        if (source !== document.querySelector('#game-frame')?.contentWindow) return;
        if (data?.type === 'stateView' && Object.hasOwn(data.payload, 'method'))
            requests.push({serial: data.payload.serial, method: data.payload.method});
        if (data?.type !== 'recordedFrame') return;
        const {serial, metrics, localState, stop} = data.payload;
        if (localState === 'cocos')
            samples.push({serial, ms: metrics.elapsedMs, frame: metrics.frame, stop});
    });
    window.seekRV = ms => new Promise((resolve, reject) => {
        const screen = document.getElementById('timeline-screen');
        const seek = document.getElementById('timeline-seek');
        const start = performance.now();
        requests.length = 0;
        function done() {
            if (!screen.dataset.rendered && screen.dataset.method !== 'unavailable') return;
            observer.disconnect();
            clearTimeout(timer);
            const ackMs = performance.now() - start;
            requestAnimationFrame(() => requestAnimationFrame(() =>
                resolve({...screen.dataset, ackMs, afterTwoRAFMs: performance.now() - start, requests})));
        }
        const observer = new MutationObserver(done);
        const timer = setTimeout(() => {
            observer.disconnect();
            reject(Error(JSON.stringify({ms, displayed:screen.dataset, requests})));
        }, 5000);
        observer.observe(screen, {attributes: true});
        seek.value = ms;
        seek.dispatchEvent(new Event('input', {bubbles:true}));
        done();
    });
}"""


def control(frame, path):
    # The daytime package uses a fixed 720x1280 design under the default 9:16 viewport.
    return frame.evaluate("""path => {
        const node = """ + FLOW + """.ui.node.getChildByPath(path);
        if (!node.activeInHierarchy) throw Error('Inactive ' + path);
        const p = node.worldPosition, s = Math.min(innerWidth / 720, innerHeight / 1280);
        const x = .5 + (p.x - 360) * s / innerWidth, y = .5 - (p.y - 640) * s / innerHeight;
        return {x, y, path, id: node.uuid};
    }""", path)


def point(box, contact):
    return box['x'] + contact['x'] * box['width'], box['y'] + contact['y'] * box['height']


def sample(page):
    n = page.evaluate('samples.length')
    page.wait_for_function('n => samples.length >= n + 3', arg=n)
    return page.evaluate('samples.at(-1)')


def slot_delta(png, live, center):
    # A whole-screen score alone would miss a swapped or missing tool icon.
    def pixels(data):
        with Image.open(io.BytesIO(data)) as image:
            x, y = (int(center['x'] * image.width), int(center['y'] * image.height))
            return [value for i in range(x-12, x+12) for j in range(y-12, y+12)
                    for value in image.getpixel((i, j))[:3]]
    return round(statistics.mean(abs(a-b) for a, b in zip(pixels(png), pixels(live))), 2)


def proposal(page, row, note_image, out):
    """Export an offline pending suggestion, never an actual approval decision."""
    loc = page.locator
    loc('#history-propose').click()
    editor = loc('#history-edit-dialog')
    axis = editor.locator('[data-field=position][data-axis=x]')
    axis.fill(str(float(axis.input_value()) + 1))
    loc('#history-edit-note').fill('离线回归测试，核对背包历史帧和选中图标。')
    loc('#history-edit-save').click()
    expect(editor).to_be_hidden()
    loc('[data-work=packages]').click()
    loc('#pkg-check').click()
    expect(loc('#pkg-history-proposals')).to_be_visible()
    loc('#pkg-include-replay').check()
    loc('#pkg-approval').screenshot(path=out)
    with page.expect_download() as download:
        loc('#pkg-history-export').click()
    report = json.loads(download.value.path().read_text(encoding='utf-8-sig'))
    assert 'decision' not in report
    item = report['history_proposals'][-1]
    ref = report['preview_reference']
    result = {'status': item['status'], 'serial': item['recordedFrame'], 'target': item['targets'][0]['id'],
              'htmlSha256': report['html_sha256'], 'reference': ref['recorded_frame'],
              'sameImage': bool(note_image and ref.get('image') == note_image),
              'sameRuntimeFrame': ref['runtime_frame'] == item['frame'] == row['frame'],
              'sameTime': ref['elapsed_ms'] == item['elapsedMs'] == row['ms']}
    loc('[data-work=review]').click()
    return result


def verify(page, game, out, report):
    loc = page.locator
    page.evaluate(MONITOR)
    loc('#file-input').set_input_files(game)
    expect(loc('#world-toggle')).to_be_enabled(timeout=45000)
    frame = live_frame(page)
    frame.wait_for_function(FLOW + ".screen === 'camp'")
    report['gameSize'] = frame.evaluate('[innerWidth,innerHeight]')
    box = loc('#game-frame').bounding_box()
    page.mouse.click(*point(box, control(frame, 'CampBag')))
    frame.wait_for_function("""() => {
        const f = """ + FLOW + """, u = f.ui;
        return f.screen === 'bag' && !u.node.getChildByPath('GuidePage').activeInHierarchy &&
            u.node.getChildByPath('Board').activeInHierarchy && u.modal.fraction === 1 && !u.flights.size;
    }""")
    source = control(frame, 'Board/Grid/Slot11/Icon')
    dest = control(frame, 'Board/Grid/Slot13/Icon')
    assert source['id'] != dest['id']
    references = {}

    def remember(label):
        contact = source if label == 'before' else control(frame, 'Board/Grid/Slot13/Icon')
        row = sample(page)
        state = frame.evaluate(RV)
        row.update(contact=contact, slots=[state['slots'][i] for i in (11, 13)], coins=state['coins'])
        report[label] = row
        references[label] = page.screenshot(path=out / (label + '-live.png'), clip=box)

    remember('before')
    assert report['before']['slots'] == [0, 0] and report['before']['coins'] == 0
    with hold(page, *point(box, source), *point(box, dest), 6, False):
        pass
    frame.wait_for_function(FLOW + '.coins === 1 && !' + FLOW + '.ui.settling')
    frame.wait_for_function(FLOW + '.ui.displayedCoins === 1')
    page.wait_for_timeout(500)
    remember('after')
    assert report['after']['slots'] == [-1, 1] and report['after']['coins'] == 1
    page.mouse.click(*point(box, control(frame, 'Board/Close')))
    frame.wait_for_function(FLOW + ".screen === 'camp' && !" + FLOW + '.ui.modal.fraction')
    sample(page)
    loc('#pause-button').click()
    page.wait_for_function('samples.at(-1)?.stop')
    # Leave the automatic editor camera open. Its suspension and restoration
    # must not advance the Director or change the recording's camera.
    expect(loc('#world-overlay')).to_be_visible()
    frozen = frame.evaluate(RV)
    clock = report['clock'] = frame.evaluate(CLOCK)
    assert clock[-1]
    assert frozen['screen'] == 'camp' and frozen['coins'] == 1
    attached = report['addedFrames'] = []
    page.on('frameattached', lambda f: attached.append(f.name))
    screen = loc('#timeline-screen')
    for key in ('before', 'after'):
        row = report[key]
        seek = loc('#timeline-seek')
        slider = seek.bounding_box()
        u = seek.evaluate('(e, ms) => (ms-e.min)/(e.max-e.min)', row['ms'])
        page.mouse.move(slider['x'] + 5.5 + u * (slider['width'] - 11), slider['y'] + slider['height']/2)
        hint = loc('#timeline-hint canvas')
        expect(hint).to_be_visible()
        row['preview'] = hint.evaluate('c => ({...c.dataset, width:c.width, height:c.height})')
        row['previewRGB'] = round(difference(references[key], hint.screenshot(path=out / (key+'-hint.png'))), 2)
        page.mouse.move(20, 20)
        row['seek'] = page.evaluate('ms => seekRV(ms)', row['ms'])
        rect = loc('#timeline-image').bounding_box()
        picture = page.screenshot(path=out / (key + '-history.png'), clip=rect)
        row['historyRGB'] = round(difference(references[key], picture), 2)
        row['slot11RGB'] = {k: slot_delta(picture, v, source) for k, v in references.items()}
        page.mouse.click(*point(rect, row['contact']))
        page.wait_for_function("""() => !document.querySelector('#history-save').hidden ||
          /没有识别|失败|没有可读取/.test(document.querySelector('#history-status').textContent)""")
        row['picked'] = page.evaluate("""() => ({
            id: document.querySelector('.history-box')?.dataset.nodeId,
            path: document.querySelector('#history-path').textContent,
            status: document.querySelector('#history-status').textContent
        })""")
        page.screenshot(path=out / (key + '-selection.png'))
        if row['picked'].get('id'):
            loc('#history-save').click()
            notes = [r for r in read_export(page)['sessions'][0]['records'] if r['kind'] == 'annotation']
            target = notes[-1]['target']
            row['approval'] = {'serial': notes[-1]['recordedFrame'], 'target': target['id'],
                               'targetFrame': target['history']['recordedFrame']}
            note_image = notes[-1].get('screenshot', {}).get('dataUrl')
            if note_image:
                jpeg = base64.b64decode(note_image.split(',')[1])
                row['noteScreenshotRGB'] = round(difference(references[key], jpeg), 2)
            row['proposal'] = proposal(page, row, note_image, out / (key + '-pending.png'))
        row['ok'] = (
            row['preview'].get('kind') == '录制画面' and row['previewRGB'] < 15
            and abs(int(row['preview']['serial']) - row['serial']) <= 1
            and row['seek'].get('picture') == 'true' and row['seek']['method'] == 'cocos'
            and row['seek']['rendered'] == str(row['serial']) and row['historyRGB'] < 12
            and row['slot11RGB'][key] < min(30, statistics.mean(row['slot11RGB'].values()))
            and row['picked'].get('id') == row['contact']['id']
            and row['picked']['path'].endswith('/' + row['contact']['path'])
            and row['approval'] == {'serial': row['serial'], 'target': row['contact']['id'],
                                    'targetFrame': row['serial']}
            and row.get('noteScreenshotRGB', 999) < 12
            and row['proposal'] == {'status': 'pending', 'serial': row['serial'],
                                    'target': row['contact']['id'], 'htmlSha256': report['gameSha256'],
                                    'reference': row['serial'], 'sameImage': True,
                                    'sameRuntimeFrame': True, 'sameTime': True}
        )
    # Exercise ordinary animation samples as well, not just the two stable endpoints.
    points = page.evaluate("""([a,b]) => samples.filter(s => s.ms >= a && s.ms <= b)""",
                           [report['before']['ms'], report['after']['ms']])
    assert len(points) >= 4
    route = [points[round(i*(len(points)-1)/3)] for i in range(4)]
    results = report['seeks'] = []
    for row in route * 3:
        results.append({'target': row['serial'], **page.evaluate('ms => seekRV(ms)', row['ms'])})
    report['ackMedianMs'] = round(statistics.median(r['ackMs'] for r in results), 2)
    report['ackMaxMs'] = round(max(r['ackMs'] for r in results), 2)
    report['afterTwoRAFMedianMs'] = round(statistics.median(r['afterTwoRAFMs'] for r in results), 2)
    report['exactSeeks'] = sum(r.get('rendered') == str(r['target']) and r.get('picture') == 'true'
                               for r in results)
    loc('#timeline-live').click()
    expect(screen).to_be_hidden()
    expect(loc('#world-overlay')).to_be_visible()
    page.wait_for_timeout(300)
    report['clockAfter'] = frame.evaluate(CLOCK)
    report['restored'] = (frame == live_frame(page) and frame.evaluate(RV) == frozen
                          and report['clockAfter'] == clock)
    report['replay'] = page.evaluate('replayCalls')
    report['pass'] = (report['before']['ok'] and report['after']['ok'] and report['restored']
                      and not attached and not report['errors'] and not report['replay']
                      and report['exactSeeks'] == len(results))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument('--game', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    data = {'workbenchSha256': hashlib.sha256(args.html.read_bytes()).hexdigest(),
            'gameSha256': hashlib.sha256(args.game.read_bytes()).hexdigest(),
            'offline': True, 'viewport': {'width': 1500, 'height': 980}, 'errors': []}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        data['browser'] = browser.version
        page = browser.new_page(offline=True, viewport=data['viewport'])
        page.set_default_timeout(30000)
        page.on('pageerror', lambda e: data['errors'].append(str(e)))
        try:
            page.goto(args.html.resolve().as_uri())
            verify(page, args.game.resolve(), args.out, data)
        except Exception:
            page.screenshot(path=args.out / 'exception.png')
            raise
        finally:
            browser.close()
            (args.out / 'verification.json').write_text(
                json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
            print(json.dumps(data, ensure_ascii=False))
    assert data['pass'], 'Historical RV merge regression, see verification.json'

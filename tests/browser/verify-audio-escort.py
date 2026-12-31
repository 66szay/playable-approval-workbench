"""Offline check of the 98f3a622e013 Cocos package. Only local test evidence is written."""

import argparse
import hashlib
import json
import traceback
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame

SHA256 = '98f3a622e013c9f4887251f11a9c494ed0d9a1b4a9719536607ebb6ec1ac6747'

# Test-only observer installed before the sandbox bridge. The side analyser has
# no output and keeps only the peak, never samples or a recording of the game.
METER = """(() => {
    const connect = AudioNode.prototype.connect, start = AudioBufferSourceNode.prototype.start;
    const links = new WeakMap(), probe = window.probe = {starts: [], peak: 0};
    let meter;
    AudioNode.prototype.connect = function (to, ...args) {
        const result = Reflect.apply(connect, this, [to, ...args]);
        links.set(this, to);
        if (to === this.context.destination && this.context instanceof AudioContext) {
            if (!meter) {
                meter = this.context.createAnalyser();
                meter.fftSize = 4096;
                const data = new Float32Array(meter.fftSize);
                setInterval(() => {
                    meter.getFloatTimeDomainData(data);
                    for (const sample of data) probe.peak = Math.max(probe.peak, Math.abs(sample));
                }, 40);
                Object.defineProperty(probe, 'state', {get: () => meter.context.state});
            }
            if (meter.context === this.context) Reflect.apply(connect, this, [meter]);
        }
        return result;
    };
    AudioBufferSourceNode.prototype.start = function (...args) {
        const result = Reflect.apply(start, this, args);
        const row = {duration: this.buffer?.duration, loop: this.loop, offset: args[1] || 0,
                     time: performance.now(), state: this.context.state,
                     output: links.get(links.get(this)) === this.context.destination};
        probe.starts.push(row);
        this.addEventListener('ended', () => {row.ended = true}, {once: true});
        return result;
    };
})();"""
READY = """async () => {
    if (!window.CocosEngine && !window.cc) return false;
    const cc = window.cc || await System.import('cc');
    return !!cc.director?.getScene()?.getComponentInChildren('EscortRun')?.model;
}"""
MONITOR = """() => {
    window.qa = {sessions: []};
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
        const result = Reflect.apply(play, this, args);
        qa.audition = this;
        return result;
    };
    addEventListener('message', ({source, data}) => {
        if (source !== document.getElementById('game-frame')?.contentWindow) return;
        if (!data?.session || data.channel !== 'playable-review-v1') return;
        if (qa.current?.id !== data.session) {
            qa.current = {id: data.session, frames: [], rows: {}, events: []};
            qa.sessions.push(qa.current);
        }
        const {type, payload} = data;
        if (type === 'audio') {
            for (const row of payload.rows) {
                qa.current.rows[row.id] = row;
                qa.current.events.push(row);
            }
        }
        if (type === 'recordedFrame' && payload.localState === 'cocos')
            qa.current.frames.push({ms: payload.metrics.elapsedMs, serial: payload.serial});
    });
}"""


def enter(page, previous=None):
    page.wait_for_function(
        'id=>qa.current && qa.current.id!==id && qa.current.frames.length>=4',
        arg=previous, timeout=90000,
    )
    game = live_frame(page)
    game.wait_for_function(READY)
    assert not game.evaluate('probe.starts.length')
    assert not page.evaluate('qa.current.events.length')
    expect(page.locator('#audio-track')).to_have_attribute('data-clips', '0')
    return game


def start(page, game):
    # Cocos listens to keydown on GameCanvas. An iframe focus alone is insufficient.
    # The loading animation can still consume a gesture after the scene exists.
    before = game.evaluate('probe.starts.length')
    for attempt in range(3):
        if page is not game or attempt:
            game.locator('#GameCanvas').click(timeout=45000)
        page.keyboard.press('d')
        try:
            game.wait_for_function(
                'n=>probe.peak>0 && probe.starts.length>n && probe.starts.some(s=>s.loop && s.output)',
                arg=before, timeout=5000,
            )
            return
        except PlaywrightTimeoutError:
            if attempt == 2 or game.evaluate('probe.starts.length') > before:
                raise


def wait_audio_state(page, game, state):
    # The playable clock freezes requestAnimationFrame and timers. Poll through
    # the host to keep sampling the native AudioContext while the frame is held.
    for _ in range(80):
        if game.evaluate('probe.state') == state:
            return
        page.wait_for_timeout(50)
    raise AssertionError(f"Expected {state}, observed {game.evaluate('probe.state')}")


def verify_export(browser, page, report):
    with page.expect_download() as download:
        page.locator('#export-game').click()
    with TemporaryDirectory() as directory:
        saved = Path(directory) / 'game.html'
        download.value.save_as(saved)
        digest = hashlib.sha256(saved.read_bytes()).hexdigest()
        assert digest == SHA256, digest
        game = browser.new_page(offline=True, viewport={'width': 405, 'height': 720})
        game.add_init_script(METER)
        errors = []
        game.on('pageerror', lambda error: errors.append(str(error)[:200]))
        game.on('request', lambda r: errors.append(r.url[:90]) if r.url.startswith(('http:', 'https:')) else None)
        game.goto(saved.as_uri(), wait_until='commit')
        game.wait_for_function(READY, timeout=90000)
        game.wait_for_timeout(800)
        assert not game.evaluate('probe.starts.length')
        start(game, game)
        game.wait_for_function('()=>probe.starts.some(s=>s.output && !s.loop)')
        report['export'] = {'sha256': digest, 'peak': game.evaluate('probe.peak'), 'errors': errors}
        game.close()
        assert not errors, errors


def inspect_history(page, game, report, out):
    loc = page.locator
    page.keyboard.press('p')
    wait_audio_state(page, game, 'suspended')
    page.wait_for_timeout(300)
    live = game.evaluate('({ms: performance.now(), starts: probe.starts, peak: probe.peak})')
    recorded = page.evaluate('qa.current')
    report['capture'] = dict(game=live, **recorded)
    rows = list(recorded['rows'].values())
    assets = report['assets']
    assert all(r['hash'] in assets for r in rows)
    loops = [r for r in rows if r['loop']]
    assert len(loops) >= 2 and loops[0]['end'] is not None and loops[-1]['offset'] > 0, loops
    assert all(assets[r['hash']]['bytes'] == 82796 for r in loops)
    assert any(r['loop'] and abs(r['gain'] - .43) < .01 for r in recorded['events'])
    pistol = next(r for r in rows if 'Pistol.mp3' in assets[r['hash']]['id'])
    assert not pistol['muted'] and pistol['end'] > pistol['start']
    point = min((f for f in recorded['frames'] if pistol['start'] <= f['ms'] < pistol['end']),
                key=lambda f: abs(f['ms'] - (pistol['start'] + pistol['end']) / 2))
    # Drag from a different time to a previously recorded point.
    slider = loc('#timeline-seek')
    box = slider.bounding_box()
    low, high = slider.evaluate('s=>[+s.min,+s.max]')
    x, y = box['x'] + 5.5, box['y'] + box['height'] / 2
    page.mouse.move(x + (box['width'] - 11) * .4, y)
    page.mouse.down()
    page.mouse.move(x + (box['width'] - 11) * (point['ms'] - low) / (high - low), y, steps=4)
    page.mouse.up()
    expect(loc('#scene-label')).to_contain_text('回看')
    expect(loc('#audio-now')).to_contain_text('Scene_Battle')
    expect(loc('#audio-now')).to_contain_text('Pistol')
    expect(loc('#timeline-screen')).to_have_attribute('data-method', 'cocos')
    loc('#audio-now').click()
    expect(loc('#audio-details')).to_contain_text('Pistol')
    expect(loc('#audio-details')).to_contain_text('Scene_Battle')
    loc('#audio-details button', has_text='Pistol').click()
    expect(loc('#group-audio .selected')).to_contain_text('Pistol')
    loc('#audio-assets').click()
    cards = loc('#group-audio .asset-card[data-index]')
    expect(cards).to_have_count(37)
    expect(loc('#group-audio .audio-duration')).to_have_count(37)
    page.wait_for_function("""()=>[...document.querySelectorAll('#group-audio .audio-duration')]
        .every(el=>el.textContent.endsWith('s'))""")
    report['durations'] = loc('#group-audio .audio-duration').all_text_contents()
    page.screenshot(path=out / 'review.png')
    loc('#audio-filter').select_option('used')
    loc('#audio-now').click()
    expect(loc('#audio-details')).to_be_visible()
    page.screenshot(path=out / 'concurrent.png')
    loc('#audio-filter').select_option('all')
    loc('#asset-search').fill('Scene_Battle')
    expect(cards).to_have_count(1)
    listen = cards.locator('[data-asset-action=preview]')
    listen.click()
    expect(listen).to_have_attribute('aria-pressed', 'true')
    page.wait_for_function('()=>qa.audition?.currentTime>0 && !qa.audition.paused')
    report['auditionSeconds'] = page.evaluate('qa.audition.currentTime')
    loc('#audio-stop').click()
    expect(listen).to_have_attribute('aria-pressed', 'false')
    assert page.evaluate('qa.audition.paused')
    cards.locator('[data-asset-action=seek]').click()
    expect(loc('#audio-now')).to_contain_text('Scene_Battle')
    report['seekMs'] = int(slider.input_value())
    assert abs(report['seekMs'] - loops[0]['start']) < 500 or abs(report['seekMs'] - loops[-1]['start']) < 500
    loc('#timeline-rate').select_option('0.5')
    loc('#timeline-play').click()
    page.wait_for_function("ms=>+document.querySelector('#timeline-seek').value>ms", arg=report['seekMs'])
    if loc('#timeline-play').get_attribute('aria-label') == '暂停回放':
        loc('#timeline-play').click()
    assert game.evaluate('performance.now()') == live['ms']
    assert game.evaluate('probe.starts.length') == len(live['starts'])
    assert page.evaluate('qa.current.events.length') == len(recorded['events'])
    loc('#timeline-live').click()
    loc('#pause-button').click()
    wait_audio_state(page, game, 'running')
    start(page, game)
    game.wait_for_function('n=>probe.starts.length>n', arg=len(live['starts']))
    report['resumed'] = True


def stage(page, report, out):
    previous = page.evaluate('qa.current.id')
    page.locator('#scene-switch').click()
    page.locator('#stage-list [data-stage=drone]').click()
    game = enter(page, previous)
    expect(page.locator('#scene-label')).to_have_text('无人机守门')
    start(page, game)
    game.wait_for_function('()=>probe.starts.filter(s=>s.duration<.07 && s.ended).length>=5')
    page.keyboard.press('p')
    wait_audio_state(page, game, 'suspended')
    page.wait_for_timeout(300)
    capture = page.evaluate('qa.current')
    report['stage'] = dict(game=game.evaluate('probe'), **capture)
    short = [r for r in capture['rows'].values() if r['duration'] < .07]
    assert all('AK_ShortShot.mp3' in report['assets'][r['hash']]['id'] for r in short)
    assert len([r for r in short if r['end'] and 45 < r['end'] - r['start'] < 85]) >= 4, short
    assert len({r['voice'] for r in short}) == sum(s['duration'] < .07 for s in report['stage']['game']['starts'])
    page.locator('#timeline').screenshot(path=out / 'drone.png')


def verify(browser, workbench, game_path, out):
    out.mkdir(parents=True, exist_ok=True)
    page = browser.new_page(offline=True, viewport={'width': 1550, 'height': 980})
    page.set_default_timeout(45000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)[:400]))
    page.add_init_script(METER)
    report = {
        'passed': False, 'gameSha256': SHA256, 'browser': browser.version, 'errors': errors,
        'workbench': workbench.name, 'workbenchSha256': hashlib.sha256(workbench.read_bytes()).hexdigest(),
    }
    try:
        page.goto(workbench.as_uri())
        page.evaluate(MONITOR)
        page.locator('#file-input').set_input_files(game_path)
        game = enter(page)
        expect(page.locator('#timeline-audio')).to_be_visible()
        assets = page.evaluate("""async()=>(await playableWorkbenchAssets()).items
            .filter(a=>a.mime.startsWith('audio/'))""")
        assert len(assets) == 37 and sum(a['bytes'] for a in assets) == 266167
        report['assets'] = {a['sha256']: a for a in assets}
        print(workbench.name, 'ready', flush=True)
        start(page, game)
        game.wait_for_function('()=>probe.starts.some(s=>s.duration>.57 && s.duration<.58 && s.ended)')
        expect(page.locator('#audio-now')).to_contain_text('Scene_Battle')
        page.locator('#timeline').screenshot(path=out / 'live.png')
        game.evaluate("()=>{dispatchEvent(new Event('blur'));dispatchEvent(new Event('focus'))}")
        game.wait_for_function('()=>probe.starts.every(s=>s.ended)')
        count = game.evaluate('probe.starts.length')
        page.wait_for_timeout(350)
        assert game.evaluate('probe.starts.length') == count
        start(page, game)
        game.wait_for_function('()=>probe.starts.some(s=>s.loop && s.offset>0)')
        page.wait_for_timeout(600)
        inspect_history(page, game, report, out)
        print(workbench.name, 'history ok', flush=True)
        previous = page.evaluate('qa.current.id')
        page.locator('#restart-button').click()
        game = enter(page, previous)
        expect(page.locator('#audio-now')).not_to_contain_text('Scene_Battle')
        start(page, game)
        expect(page.locator('#audio-now')).to_contain_text('Scene_Battle')
        assert game.evaluate('probe.starts.find(s=>s.loop).offset') == 0
        report['restart'] = True
        print(workbench.name, 'restart ok', flush=True)
        if workbench == WORKBENCH:
            stage(page, report, out)
            print(workbench.name, 'stage ok', flush=True)
        verify_export(browser, page, report)
        assert not errors, errors
        assert hashlib.sha256(game_path.read_bytes()).hexdigest() == SHA256
        report['passed'] = True
        print(workbench.name, 'passed', flush=True)
    except Exception:
        report['failure'] = traceback.format_exc()
        print(report['failure'], flush=True)
        raise
    finally:
        if not report['passed']:
            page.screenshot(path=out / 'failure.png')
            report['last'] = page.evaluate('qa.current')
        (out / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--game', type=Path, required=True)
    parser.add_argument('--out', type=Path, default=Path('evidence/audio-1230/escort'))
    parser.add_argument('--edition', choices=['full', 'lite', 'both'], default='both')
    args = parser.parse_args()
    game = args.game.resolve(strict=True)
    assert hashlib.sha256(game.read_bytes()).hexdigest() == SHA256, 'Expected the verified 98f3a622e013 package'
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        for name, path in [('full', WORKBENCH), ('lite', WORKBENCH.with_name('playable-workbench-lite.html'))]:
            if args.edition in ('both', name):
                verify(browser, path, game, args.out / name)
        browser.close()


if __name__ == '__main__':
    main()

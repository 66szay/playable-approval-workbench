"""Offline audio regression for both workbench editions. All sounds are test signals."""
import base64
import hashlib
import io
import json
import math
import struct
import tempfile
import wave
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame


def wav(ms, frequency):
    stream = io.BytesIO()
    with wave.open(stream, "wb") as f:
        f.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        f.writeframes(b''.join(struct.pack('<h', round(600 * math.sin(i * frequency * math.pi / 4000)))
                               for i in range(ms * 8)))
    return stream.getvalue()


def url(raw):
    return 'data:audio/wav;base64,' + base64.b64encode(raw).decode()


CLIPS = [wav(1350, 220), wav(69, 470), wav(1850, 120), wav(1550, 360)]
REPLACEMENT = wav(230, 330)
GAME = """<!doctype html><head><meta charset="utf-8">
<script type="application/json" id="playable-stages">
{{"version":1,"stages":[{{"id":"a","name":"开始"}},{{"id":"b","name":"下一关"}}]}}
</script></head><body>
<button id="start" style="padding:20px">播放</button><p id="state">就绪</p>
<audio id="amb" title="环境" src="{}"></audio>
<audio id="shot" title="点射" src="{}"></audio>
<audio id="effect" title="提示" src="{}"></audio>
<audio id="other" title="提示" src="{}"></audio>
<script>
const get = id=>document.getElementById(id);
const read = async id => (await fetch(get(id).src)).arrayBuffer();
get('start').onclick=async()=>{{
  const ctx=window.ctx=new AudioContext();
  await ctx.resume();
  const gain = window.level=ctx.createGain();
  gain.connect(ctx.destination);
  gain.gain.value = 0.25;
  const a=await ctx.decodeAudioData(await read('amb'));
  const b=await new Promise(async ok=>ctx.decodeAudioData(await read('shot'),ok));
  const run=(buffer,loop,delay=0)=>{{
    const node=ctx.createBufferSource();
    node.buffer=buffer; node.loop=loop; node.connect(gain);
    node.start(ctx.currentTime+delay);
    return node;
  }};
  window.loopNode=run(a,true);
  run(b,false,.18); run(b,false,.20);
  const cancelled=run(b,false,.28); cancelled.stop(ctx.currentTime+.1);
  const el=window.fx=new Audio(get('effect').src);
  el.loop=true;
  await el.play();
  get('state').textContent='播放中';
  window.duration=b.duration;
}};
</script></body>""".format(*tuple(map(url, CLIPS)))

PROBE = """if(self===top) {
 window.played = {};
 addEventListener('message',e=>{
   if(e.source === document.getElementById('game-frame')?.contentWindow && e.data?.type==='audio')
     for(const r of e.data.payload.rows) played[r.id]=r;
 });
}"""


def check(browser, workbench, out):
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 910})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_default_timeout(7500)
    page.add_init_script(PROBE)
    page.goto(workbench.as_uri())
    loc = page.locator
    game = page.frame_locator('#game-frame')
    track = loc('#audio-track')
    now = loc('#audio-now')
    rows = loc('.audio-row')

    def load(text):
        loc('#file-input').set_input_files({"name": 'mix.html', "mimeType": 'text/html', "buffer": text.encode()})
        expect(loc('#pause-button')).to_be_enabled()

    def play():
        game.locator('#start').click()
        expect(game.locator('#state')).to_have_text('播放中')

    load(GAME)
    play()
    page.wait_for_function("Object.values(played).filter(r=>r.hash && r.end!=null).length===2")
    expect(track).to_have_attribute('data-clips', '4')
    expect(track).to_have_attribute('data-active', '2')
    expect(now).to_contain_text('环境')
    expect(now).to_contain_text('提示')
    game_frame = live_frame(page)
    first = page.evaluate("Object.values(played)")
    assert len(first) == 4 and sum(r['loop'] for r in first) == 2, first
    short = [r for r in first if not r['loop']]
    for r in short:
        assert r['hash'] == hashlib.sha256(CLIPS[1]).hexdigest(), r
        assert 50 < r['end'] - r['start'] < 90, r
    assert abs(short[0]['start'] - short[1]['start']) < 40
    game_frame.evaluate("level.gain.value=0;fx.muted=true")
    expect(track).to_have_attribute('data-active', '0')
    expect(now).to_contain_text('静音')
    game_frame.evaluate("level.gain.value=.25;fx.muted=false")
    expect(track).to_have_attribute('data-active', '2')
    page.wait_for_timeout(300)
    loc('#pause-button').click()
    page.wait_for_function("document.getElementById('timeline-record').innerText.includes('已暂停')")
    game_frame.wait_for_function("ctx.state==='suspended' && fx.paused", polling=40)
    snapshot = game_frame.evaluate('[ctx.currentTime,fx.currentTime]')
    page.wait_for_timeout(180)
    assert snapshot == game_frame.evaluate('[ctx.currentTime,fx.currentTime]')
    initial = page.evaluate("Object.keys(played).length")
    now.click()
    expect(loc('#audio-details button')).to_have_count(2)
    loc('#audio-details button').first.click()
    expect(rows).to_have_count(4)
    expect(loc('.audio-row.selected')).to_have_count(1)
    expect(loc('.audio-name').nth(2)).not_to_have_text(loc('.audio-name').nth(3).inner_text())
    expect(loc('.audio-duration').nth(1)).to_have_text('0.069s')
    expect(loc('.audio-uses').nth(1)).to_have_text('2 次')
    expect(loc('.audio-uses').nth(3)).to_be_disabled()
    loc('#audio-filter').select_option('unused')
    expect(loc('.audio-row:visible')).to_have_count(1)
    loc('#audio-filter').select_option('all')
    loc('#asset-search').fill('环境')
    expect(rows).to_have_count(1)
    loc('#asset-search').fill('')
    loc('.audio-play').first.click()
    expect(loc('.audio-row.playing')).to_have_count(1)
    loc('.audio-play').nth(2).click()
    expect(loc('.audio-row.playing')).to_have_count(1)
    loc('#audio-stop').click()
    expect(loc('.audio-row.playing')).to_have_count(0)
    assert page.evaluate("Object.keys(played).length") == initial
    loc('.audio-uses').nth(1).click()
    expect(now).to_contain_text('点射')
    expect(loc('#timeline-live')).to_be_enabled()
    expect(loc('#timeline-screen')).to_be_visible()
    span = "()=>{const s=document.getElementById('timeline-seek');return s.max-s.min}"
    width = page.evaluate(span)
    loc('#audio-zoom').select_option('4')
    assert abs(page.evaluate(span) - width / 4) <= 1
    name = 'lite' if 'lite' in workbench.stem else 'full'
    page.screenshot(path=out / (name + '-seek.png'))
    loc('#audio-zoom').select_option('1')
    rect = track.bounding_box()
    # Click an early point in the first continuous loop.
    start = min(r['start'] for r in first)
    low = float(loc('#timeline-seek').get_attribute('min'))
    x = rect['x'] + (start + 100 - low) / width * rect['width']
    page.mouse.move(x, rect['y'] + 4)
    expect(loc('#audio-tip')).to_be_visible()
    page.mouse.click(x, rect['y'] + 4)
    expect(loc('.audio-row.selected')).to_have_count(1)
    page.mouse.move(rect['x'] + rect['width'] * .33, rect['y'] + 8)
    page.mouse.down()
    page.mouse.move(rect['x'] + rect['width'] * .55, rect['y'] + 8, steps=4)
    page.mouse.up()
    expect(loc('#timeline-live')).to_be_enabled()
    loc('#timeline-play').click()
    expect(loc('#timeline-play')).to_have_attribute('aria-label', '回放')
    assert page.evaluate("Object.keys(played).length") == initial
    loc('#timeline-live').click()
    loc('#pause-button').click()
    game_frame.wait_for_function("ctx.state==='running' && !fx.paused")
    loc('#timeline-record').click()
    page.wait_for_function("Object.values(played).every(r=>r.end!==null)")
    page.wait_for_timeout(170)
    loc('#timeline-record').click()
    page.wait_for_function("Object.values(played).filter(r=>r.end===null).length===2")
    loc('#audio-collapse').click()
    expect(loc('#group-audio')).not_to_have_attribute('open', '')
    loc('#audio-assets').click()
    loc('.audio-play').first.click()
    loc('#scene-switch').click()
    loc('#stage-list [data-stage=b]').click()
    expect(game.locator('#state')).to_have_text('就绪')
    expect(track).to_have_attribute('data-clips', '0')
    expect(loc('.audio-row.playing')).to_have_count(0)
    expect(loc('.audio-uses:enabled')).to_have_count(0)
    loc('#audio-assets').click()
    shot = rows.nth(1)
    with page.expect_file_chooser() as fc:
        shot.locator('[data-asset-action=replace]').click()
    fc.value.set_files({"name": 'new.wav', "mimeType": 'audio/wav', "buffer": REPLACEMENT})
    expect(shot.locator('.audio-duration')).to_have_text('0.230s')
    with page.expect_download() as download:
        shot.locator('[data-asset-action=save]').click()
    assert Path(download.value.path()).read_bytes() == REPLACEMENT
    loc('#asset-apply').click()
    expect(loc('#asset-apply')).to_be_disabled()
    play()
    expect(shot.locator('.audio-uses')).to_have_text('2 次')
    assert abs(live_frame(page).evaluate('duration') - .23) < .002
    with page.expect_download() as download:
        loc('#export-game').click()
    exported = out / (name + '-adjusted.html')
    download.value.save_as(exported)
    assert exported.read_text(encoding='utf-8-sig') == GAME.replace(url(CLIPS[1]), url(REPLACEMENT))
    standalone = browser.new_page(offline=True)
    standalone.goto(exported.as_uri())
    standalone.locator('#start').click()
    expect(standalone.locator('#state')).to_have_text('播放中')
    assert standalone.evaluate('Math.abs(duration-.23)<.002 && ctx.state==="running" && !fx.paused')
    standalone.close()
    shot.locator('[data-asset-action=restore]').click()
    loc('#asset-apply').click()
    expect(shot.locator('.audio-duration')).to_have_text('0.069s')
    with page.expect_download() as download:
        loc('#export-game').click()
    assert Path(download.value.path()).read_text(encoding='utf-8-sig') == GAME
    load('<!doctype html><body>Silent</body>')
    expect(game.locator('body')).to_have_text('Silent')
    loc('#audio-assets').click()
    expect(rows).to_have_count(0)
    expect(track).to_have_attribute('data-clips', '0')
    assert not errors, errors
    page.close()
    return {'edition': name, 'starts': first, 'replacementBytes': len(REPLACEMENT), 'errors': errors}


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        directory = (args.out or Path(tmp)).resolve()
        directory.mkdir(parents=True, exist_ok=True)
        browser = pw.chromium.launch(channel='chrome')
        results = []
        for path in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
            try:
                results.append(check(browser, path, directory))
                print('PASS', path.name, flush=True)
            except Exception:
                browser.contexts[0].pages[0].screenshot(path=directory / 'failure.png', timeout=3000)
                raise
        (directory / 'results.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
        browser.close()

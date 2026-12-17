"""Test actual state restore, branching time, timer queues, and unsupported clips offline."""
import json

from playwright.sync_api import expect, sync_playwright
from review_test_support import APPROVAL_DEMO, WORKBENCH, live_frame, read_export


GAME = b"""<!doctype html><style>body{background:#abe}button{padding:24px}</style>
<button id=add>Add</button><p id=total></p><p id=other></p><script>
const output = document.querySelector('#total');
let data = {points:0, tick:0, alarms:0, orphan:0};
function draw(){ output.textContent = data.points; }
document.getElementById('add').onclick = () => { data.points++; draw() };
function update(){data.tick++;requestAnimationFrame(update)}
window.playableReviewRewind = {
  capture: () => data,
  restore(saved) { data = saved; draw() }
};
function alarm() {
  setTimeout(() => { data.alarms++ }, 900);
}
function abandoned() {
  setInterval(() => { data.orphan++ }, 60);
}
update(); draw();
</script>"""


def seek(page, when):
    page.locator('#timeline-seek').evaluate("""(r, value) => {
        r.value = value; r.dispatchEvent(new Event('input',{bubbles:true}));
    }""", when)
    expect(page.locator('#timeline-image')).to_be_visible()
    expect(page.locator('#status-dot')).to_have_attribute('data-state', 'paused')


def rewind(page, when):
    seek(page, when)
    page.locator('#timeline-restore').click()
    expect(page.locator('#timeline-screen')).to_be_hidden()
    expect(page.locator('#pause-label')).to_have_text('继续')
    expect(page.locator('#timeline-seek')).to_have_attribute('max', str(when))


def pause(page):
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    page.wait_for_function("window.samples.at(-1)?.stop")
    return page.evaluate('window.samples.at(-1)')


def collect(demo):
    # The iframe may just have become interactive again. Wait for its first
    # composited frame at the restored logical resolution before clicking.
    # Test-only callbacks must not enter the game's scheduler trace.
    demo.page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
    demo.locator('#collect').click()


def check(browser, path, lite):
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 940})
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(path.as_uri())
    page.evaluate("""() => {
        window.samples = [];
        window.addEventListener('message', ({source, data}) => {
            if (data?.type !== 'recordedFrame' || source !== document.querySelector('#game-frame')?.contentWindow) return;
            const {serial,metrics,stop,canRestore} = data.payload;
            samples.push({serial,ms:metrics.elapsedMs,frame:metrics.frame,stop,canRestore});
        });
    }""")
    loc = page.locator
    loc('#file-input').set_input_files({'name':'clock.html','mimeType':'text/html','buffer':GAME})
    expect(loc('#timeline-play')).to_be_enabled()
    game = live_frame(page)
    game.locator('#add').click()
    game.evaluate('alarm()')
    target = pause(page)
    assert target['canRestore']
    original = game.evaluate('() => [data,performance.now(),Date.now(),innerWidth,innerHeight]')
    assert original[0]['points'] == 1 and original[0]['alarms'] == 0
    loc('#pause-button').click()
    expect(loc('#pause-label')).to_have_text('暂停')
    if lite:
        # Chrome's input hit test can still refer to the inert surface until
        # a new interactive frame is composited after the button updates.
        expect(loc('#game-frame')).not_to_have_attribute('inert','')
        game.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
    game.evaluate('abandoned()')
    game.locator('#add').click()
    loc('#aspect-ratio').select_option('landscape')
    game.wait_for_function('data.alarms === 1 && data.orphan >= 1')
    assert game.evaluate('data.points') == 2
    rewind(page, target['ms'])
    assert game.evaluate('() => [data,performance.now(),Date.now(),innerWidth,innerHeight]') == original
    page.wait_for_timeout(180)
    assert game.evaluate('data') == original[0]
    expect(game.locator('#total')).to_have_text('1')
    if not lite:
        expect(loc('#pick-button')).to_have_attribute('aria-pressed','true')
        game.locator('#add').click()
        expect(loc('#selection-box')).to_be_visible()
        expect(game.locator('#total')).to_have_text('1')
        expect(loc('#frame-value')).to_have_text(str(target['frame']))
        assert any(row['kind'] == 'rewind' for row in read_export(page)['sessions'][0]['records'])
    page.keyboard.press('p')
    expect(loc('#pause-label')).to_have_text('暂停')
    game.wait_for_function('data.alarms === 1')
    assert game.evaluate('data.orphan') == 0
    assert game.evaluate('data.tick') > original[0]['tick']
    game.locator('#add').click()
    expect(game.locator('#total')).to_have_text('2')
    # The timer replayed once. Repeating the same checkpoint must not reuse
    # the already mutated copy or accidentally restore the abandoned interval.
    rewind(page, target['ms'])
    assert game.evaluate('data') == original[0]
    loc('#file-input').set_input_files(APPROVAL_DEMO)
    expect(loc('#file-name')).to_contain_text(APPROVAL_DEMO.name)
    demo = live_frame(page)
    expect(demo.locator('#score')).to_have_text('0')
    collect(demo)
    expect(demo.locator('#score')).to_have_text('2')
    page.evaluate('samples.length=0')
    saved = pause(page)
    loc('#pause-button').click()
    expect(loc('#pause-label')).to_have_text('暂停')
    collect(demo)
    expect(demo.locator('#score')).to_have_text('4')
    page.wait_for_timeout(350)
    rewind(page, saved['ms'])
    expect(demo.locator('#score')).to_have_text('2')
    loc('#pause-button').click()
    expect(loc('#pause-label')).to_have_text('暂停')
    collect(demo)
    expect(demo.locator('#score')).to_have_text('4')
    loc('[data-work=params]').click()
    value = loc('[data-path="reward.points"] input[type=number]').first
    value.fill('5')
    value.press('Tab')
    expect(loc('#params-status')).to_contain_text('已应用')
    seek(page, saved['ms'])
    expect(loc('#timeline-restore')).to_be_enabled()
    loc('#timeline-restore').click()
    expect(loc('#timeline-screen')).to_be_hidden(timeout=20000)
    expect(page.frame_locator('#game-frame').locator('#score')).to_have_text('2')
    assert live_frame(page).evaluate("playableReviewParams.get('reward.points')")==2
    loc('#file-input').set_input_files({'name':'plain.html','mimeType':'text/html','buffer':b'<button>Go</button><input>'})
    expect(loc('#timeline-prev')).to_be_enabled()
    loc('#timeline-prev').click()
    expect(loc('#timeline-restore')).to_be_enabled()
    loc('#timeline-live').click()
    loc('#pause-button').click()
    expect(loc('#pause-label')).to_have_text('暂停')
    live_frame(page).locator('input').fill('unrecorded')
    page.wait_for_function('window.samples.slice(-3).every(s => !s.canRestore)')
    loc('#timeline-prev').click()
    expect(loc('#timeline-restore')).to_be_disabled()
    expect(loc('#timeline-restore-status')).to_contain_text('仅可回看')
    loc('#timeline-live').click()
    expect(loc('#pause-label')).to_have_text('继续')
    assert not errors, errors
    page.close()
    return {'checkpoint':target,'dateAndRaf':True,'restoredTimer':True,'futureTimerRemoved':True,
            'repeated':True,'crossOrientation':True,'demo':True,'preEditRestored':True,'fallback':True}


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        try:
            result = {'full':check(browser,WORKBENCH,False),
                      'lite':check(browser,WORKBENCH.with_name('playable-workbench-lite.html'),True)}
            print(json.dumps(result))
        finally:
            browser.close()

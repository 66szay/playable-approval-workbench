"""Two-phase replay of an ordinary DOM game, including failure and cancellation."""
import json
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame, native_drop


GAME = b"""<!doctype html><meta charset="utf-8">
<style>
body { margin: 0; display: grid; place-content: center; gap: 12px; min-height: 100vh;
       background: #111; color: white; }
button { width: 130px; height: 36px }
</style>
<output>0</output><button class="one">+1</button><button id="ten">+10</button>
<button id="trusted">Trusted only</button>
<script>
  window.boot = [innerWidth, innerHeight];
  window.rolls = [];
  window.ticks = 0;
  function frame(){ ticks++; requestAnimationFrame(frame) }
  requestAnimationFrame(frame);
  const score = document.querySelector('output');
  function add(n){
    rolls.push(Math.random());
    score.value = Number(score.value) + n;
  }
  const one = document.querySelector('.one');
  // The recorded target id is untrusted game data, including markup.
  one.id = '<' + '/script><script>window.injected=true<' + '/script>';
  one.onclick = () => add(1);
  document.querySelector('#ten').onclick = () => add(10);
  document.querySelector('#trusted').onclick = event => {
    if (!event.isTrusted) return;
    add(100);
    document.body.style.backgroundColor = '#eef';
    document.body.style.color = '#111';
  };
</script>"""

# The recording has one frame scheduled by a physical input. A candidate cannot
# find that callback and must remain isolated while a different file is loaded.
WAITING = b"""<!doctype html><button>Start</button><script>
document.querySelector('button').onclick = e => {
  if (e.isTrusted) requestAnimationFrame(() => e.target.textContent = 'Frame ready');
};
</script>"""


def load(page, source):
    page.locator('#file-input').set_input_files({
        'name': 'game.html', 'mimeType': 'text/html', 'buffer': source})
    expect(page.locator('#pause-button')).to_be_enabled()
    return live_frame(page)


def sample(page):
    count = page.evaluate('samples.length')
    page.wait_for_function('n => samples.length >= n + 3', arg=count)
    item = page.evaluate('samples.at(-1)')
    assert item['replay'], item
    return item


def seek(page, target):
    page.locator('#timeline-seek').evaluate("""(el, ms) => {
        el.value = ms;
        el.dispatchEvent(new Event('input', {bubbles:true}));
    }""", target['ms'])
    expect(page.locator('#timeline-image')).to_have_attribute('data-serial', str(target['serial']))
    expect(page.locator('#timeline-restore')).to_be_enabled()
    page.locator('#timeline-restore').click()


def press(page, selector):
    # Real pointer coordinates also work after a historical custom-size restore.
    box = page.locator('#game-frame').bounding_box()
    u, v = live_frame(page).locator(selector).evaluate("""el => {
        const r = el.getBoundingClientRect();
        return [(r.left+r.width/2)/innerWidth, (r.top+r.height/2)/innerHeight];
    }""")
    page.mouse.click(box['x'] + u * box['width'], box['y'] + v * box['height'])


def verify(browser, workbench, replacement, lite):
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 960})
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(workbench.as_uri())
    page.evaluate("""() => {
        window.samples = [];
        addEventListener('message', ({source, data}) => {
            if (source !== document.querySelector('#game-frame')?.contentWindow ||
                data?.type !== 'recordedFrame') return;
            const {serial, metrics, generation, replay} = data.payload;
            samples.push({serial, frame: metrics.frame, ms: metrics.elapsedMs, generation, replay});
        });
    }""")
    frame = load(page, GAME)
    frame.wait_for_function('window.ticks > 3')
    assert not frame.evaluate('!!(window.playableReviewScene || window.playableReviewRewind)')
    boot = frame.evaluate('boot')
    assert 0 < boot[0] < boot[1], boot
    score = page.frame_locator('#game-frame').locator('output')
    pause = page.locator('#pause-label')

    def advance(selector, amount):
        press(page, selector)
        expect(score).to_have_text(str(amount))

    def restore(target, amount, rolls):
        old = live_frame(page)
        seek(page, target)
        expect(page.locator('#timeline-screen')).to_be_hidden(timeout=20000)
        expect(page.locator('#replay-candidate')).to_have_count(0)
        expect(page.locator('#frame-wrap iframe')).to_have_count(1)
        expect(pause).to_have_text('继续')
        expect(page.locator('#timeline-seek')).to_have_attribute('max', str(target['ms']))
        expect(score).to_have_text(str(amount))
        assert old.is_detached()
        new = live_frame(page)
        assert new.evaluate('boot') == boot
        assert new.evaluate('rolls') == rolls
        assert not new.evaluate('window.injected || !!window.__reviewReplay')
        assert page.locator('#game-frame').evaluate(
            "el => el.srcdoc.split('window.__reviewReplay=JSON.parse(').length === 2")
        expect(page.locator('#game-frame')).to_have_attribute('sandbox', 'allow-scripts allow-pointer-lock')
        if not lite:
            expect(page.locator('#frame-value')).to_have_text(str(target['frame']))
            expect(page.locator('#pick-button')).to_have_attribute('aria-pressed', 'true')
            press(page, '#ten')
            expect(page.locator('.tree-item[aria-pressed=true]')).to_have_count(1)
            expect(score).to_have_text(str(amount))
            expect(page.locator('#history-select option')).to_have_count(1)
        now = new.evaluate('[ticks, performance.now()]')
        page.wait_for_timeout(150)
        assert new.evaluate('[ticks, performance.now()]') == now
        page.keyboard.press('p')
        expect(pause).to_have_text('暂停')
        new.wait_for_function('n => ticks > n', arg=now[0])

    advance('.one', 1)
    start = sample(page)
    first_roll = frame.evaluate('rolls')
    page.locator('#aspect-ratio').select_option('landscape')
    frame.wait_for_function('innerWidth > innerHeight')
    advance('#ten', 11)
    target = sample(page)
    target_rolls = frame.evaluate('rolls')
    advance('.one', 12)
    sample(page)
    restore(target, 11, target_rolls)
    advance('#ten', 21)
    branch = sample(page)
    assert branch['serial'] > target['serial'] and branch['generation'] > target['generation']
    branch_rolls = live_frame(page).evaluate('rolls')
    advance('.one', 22)
    sample(page)
    restore(branch, 21, branch_rolls)
    restore(start, 1, first_roll)
    assert live_frame(page).evaluate('[innerWidth, innerHeight]') == boot

    # A synthetic click cannot reproduce the large trusted-only visual change.
    # The failed attempt must leave the exact old game, controls and port intact.
    advance('#trusted', 101)
    mismatch = sample(page)
    advance('.one', 102)
    sample(page)
    before = live_frame(page)
    seek(page, mismatch)
    expect(page.locator('#toast')).to_contain_text('回溯失败', timeout=20000)
    expect(page.locator('#timeline-screen')).to_be_visible()
    expect(page.locator('#replay-candidate')).to_have_count(0)
    assert not before.is_detached()
    page.locator('#timeline-live').click()
    expect(pause).to_have_text('继续')
    expect(score).to_have_text('102')
    page.locator('#pause-button').click()
    expect(pause).to_have_text('暂停')
    advance('.one', 103)
    native_drop(page.context.new_cdp_session(page), page.locator('#game-frame'), [replacement])
    expect(page.locator('#file-name')).to_have_text(replacement.name)
    expect(page.frame_locator('#game-frame').get_by_text('replacement')).to_be_visible()
    assert before.is_detached()

    # Importing another file while replay is pending must also discard the candidate.
    page.locator('#close-game').click()
    expect(page.locator('#game-frame')).to_have_count(0)
    before = load(page, WAITING)
    before.locator('button').click()
    expect(before.locator('button')).to_have_text('Frame ready')
    target = sample(page)
    seek(page, target)
    expect(page.locator('#replay-candidate')).to_be_attached()
    expect(page.locator('#frame-wrap iframe')).to_have_count(2)
    page.locator('#timeline-cancel').click()
    expect(page.locator('#replay-candidate')).to_have_count(0)
    expect(page.locator('#timeline-restore')).to_be_enabled()
    expect(page.locator('#timeline-screen')).to_be_visible()
    assert not before.is_detached()
    expect(before.locator('button')).to_have_text('Frame ready')
    # The same rewind point can be retried after aborting a pending candidate.
    page.locator('#timeline-restore').click()
    expect(page.locator('#replay-candidate')).to_be_attached()
    page.locator('#file-input').set_input_files(replacement)
    expect(page.locator('#replay-candidate')).to_have_count(0)
    expect(page.locator('#frame-wrap iframe')).to_have_count(1)
    expect(page.locator('#game-actions')).not_to_have_attribute('inert', '')
    expect(page.frame_locator('#game-frame').get_by_text('replacement')).to_be_visible()
    expect(pause).to_have_text('暂停')
    assert before.is_detached()
    assert not errors, errors
    page.close()
    return {'bootViewport': boot, 'restores': 3, 'newBranch': branch, 'failureKeptGame': True,
            'cancelAndRetry': True,
            'dropAfterSwap': True, 'switchedDuringReplay': True, 'pageErrors': errors}


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        replacement = Path(tmp) / 'replacement.html'
        replacement.write_text('<p>replacement</p>', encoding='utf8')
        browser = pw.chromium.launch(channel='chrome')
        try:
            lite = WORKBENCH.with_name('playable-workbench-lite.html')
            print(json.dumps({'browser': browser.version, 'offline': True,
                              'full': verify(browser, WORKBENCH, replacement, False),
                              'lite': verify(browser, lite, replacement, True)}))
        finally:
            browser.close()

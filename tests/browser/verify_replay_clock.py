"""A closure-only, touch-controlled game without any review API."""
import json

from playwright.sync_api import sync_playwright, expect
from review_test_support import WORKBENCH, live_frame, read_export


GAME = b"""<!doctype html>
<style>body{margin:0}button{width:100vw;height:75vh;touch-action:none}</style>
<button id="tile">Touch</button><output></output><script>
(() => {
  const tile = document.getElementById('tile'), out = document.querySelector('output');
  let presses = 0, settled = 0, touch = 0, roll = 0, steps = 0, keys = 0, running = 0;
  const paint = () => {
    out.value = JSON.stringify({presses,settled,touch,roll,steps,keys,running});
    tile.style.background = presses === 1 ? '#59df92' : '#ea8653';
  };
  tile.addEventListener('touchstart', event=>{
    event.preventDefault();
    touch += Math.round(event.changedTouches[0].clientX);
    presses++;
    roll = (Math.random() * 1e8)|0;
    setTimeout(()=>{settled++;paint()}, 1800);
    if(presses===2) setInterval(()=>{running++;paint()}, 40);
    paint();
  }, {passive:false});
  window.addEventListener('keydown',e=>{if(e.key==='ArrowRight'){keys++;paint()}});
  setInterval(()=>{steps++;paint()}, 70);
  paint();
})();
</script>"""


def state(page):
    return json.loads(live_frame(page).locator('output').text_content())


def verify(browser, path, lite):
    page = browser.new_page(offline=True, has_touch=True, viewport={'width':1400,'height':920})
    page.set_default_timeout(12000)
    errors = []
    page.on('pageerror', lambda e:errors.append(str(e)))
    page.goto(path.as_uri())
    loc = page.locator
    loc('#file-input').set_input_files({'name':'touch.html','mimeType':'text/html','buffer':GAME})
    expect(loc('#timeline-play')).to_be_enabled()
    old = live_frame(page)
    assert not old.evaluate('!!window.playableReviewRewind')
    old.locator('#tile').focus()
    page.keyboard.press('ArrowRight')
    old.locator('#tile').tap()
    old.wait_for_function("JSON.parse(document.querySelector('output').value).presses===1")
    loc('#pause-button').click()
    expect(loc('#timeline-marks')).to_be_enabled()
    before = state(page)
    assert before['touch'] > 0 and before['keys'] == 1 and before['settled']==0
    loc('#pause-button').click()
    expect(loc('#pause-label')).to_have_text('暂停')
    old.locator('#tile').tap()
    old.wait_for_function("JSON.parse(document.querySelector('output').value).running>2")
    loc('#timeline-marks').select_option(index=1)
    expect(loc('#timeline-restore')).to_be_enabled()
    # Chrome can deliver the child frame lifecycle event after the parent has
    # hidden the timeline. Both must complete before inspecting the new game.
    with page.expect_event('framedetached', predicate=lambda frame: frame == old):
        loc('#timeline-restore').click()
    expect(loc('#timeline-screen')).to_be_hidden()
    assert old.is_detached()
    restored = state(page)
    assert restored == before, (restored, before)
    page.wait_for_timeout(220)
    assert state(page)==before
    page.keyboard.press('p')
    expect(loc('#pause-label')).to_have_text('暂停')
    current = live_frame(page)
    current.wait_for_function("JSON.parse(document.querySelector('output').value).settled===1")
    result = state(page)
    assert result['presses']==1 and result['running']==0 and result['steps']>before['steps']
    assert result['roll']==before['roll']
    if not lite:
        record = next(r for r in read_export(page)['sessions'][0]['records'] if r['kind']=='rewind')
        assert 'rows' not in record and 'pixels' not in record
    with page.expect_download() as exported:
        loc('#export-game').click()
    assert exported.value.path().read_bytes() == GAME
    assert not errors, errors
    page.close()
    return {'original':before,'continued':result,'errors':errors}


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome')
        try:
            print(json.dumps({'full':verify(browser,WORKBENCH,False),
                              'lite':verify(browser,WORKBENCH.with_name('playable-workbench-lite.html'),True)}))
        finally:
            browser.close()

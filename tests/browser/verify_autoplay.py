"""Drive both offline editions through the same gameplay, takeover and recording checks."""
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame

TAP = {'action': 'tap', 'target': '#collect'}
GOAL = '拾取补给、拖动物资并按 D 交付 <b>一份</b>'
STAGES = [{'id': 'warehouse', 'name': '仓库'}, {'id': 'camp', 'name': '营地'}]
MAIN = {
    'name': '补给主线', 'goal': GOAL,
    'steps': [
        TAP,
        {'action': 'waitFor', 'target': '#receipt', 'text': '已领取'},
        {'action': 'drag', 'from': [0.2, 0.65], 'to': [0.8, 0.65], 'duration': 320},
        {'action': 'key', 'code': 'KeyD'},
        {'action': 'waitFor', 'target': '#receipt', 'text': '交付完成', 'timeout': 1500},
    ],
}
TIMEOUT = {
    'stageId': 'warehouse', 'name': '仓库', 'goal': '等待库存',
    'steps': [{'action': 'waitFor', 'target': '#receipt', 'text': '库存', 'timeout': 300}, TAP],
}
DELAYED = {
    'name': '补给', 'goal': '分两次领取',
    'steps': [TAP, {'action': 'wait', 'ms': 1100}, TAP],
}
ROUTE = {
    'name': '现场托管', 'goal': '从当前位置取货，跨场景交付',
    'steps': [
        {**TAP, 'checkpoint': {'stage': 'one', 'point': 'begin', 'position': [0, 0]}},
        {'action': 'tap', 'target': '#wrong', 'checkpoint': {'stage': 'one', 'point': 'far', 'position': [1, 5]}},
        {'action': 'tap', 'target': '$pickup', 'checkpoint': {'stage': 'one', 'point': 'near', 'position': [8, 5]}},
        {'action': 'tap', 'target': '#wrong', 'checkpoint': {'stage': 'one', 'point': 'old', 'position': [7.8, 4.9]}},
        {'action': 'drag', 'from': '$from', 'to': '$to', 'duration': 400,
         'checkpoint': {'stage': 'two', 'point': 'drop'}},
    ],
}


def route_game():
    # Probe data exists only in the preview block. The game's own state,
    # canvas hit tests and completion condition survive a plain HTML export.
    spec = json.dumps({'version': 1, 'plans': [ROUTE]}, ensure_ascii=False)
    block = (f'<!--wb-autoplay:start--><script id="playable-autoplay" type="application/json">{spec}</script>'
             '<script id="playable-autoplay-probe">window.__WB_AUTOPLAY_STATE__ = () => ({'
             '...window.route, targets:{pickup:"#take",from:[0.2,0.65],to:[0.8,0.65]}'
             '})</script><!--wb-autoplay:end-->')
    plain = """<!doctype html><head><meta charset="utf-8"></head><body>
        <p id="name">跨场景</p>
        <button id="collect">0</button><button id="take">取货</button><button id="wrong">错过的站点</button>
        <p id="log"></p><canvas style="position:fixed;left:0;top:50%;width:100%;height:45%"></canvas>
        <script>
        const button = document.getElementById('collect'), log = document.getElementById('log');
        window.route = {stage:'one', point:'begin', position:[0, 0]};
        button.onclick = () => {
          button.textContent = String(Number(button.textContent) + 1);
          log.textContent += '开局';
          window.route = {stage:'one', position:[7.8, 4.9], completed:['begin','old'], busy:true};
          setTimeout(() => { window.route.busy = false; }, 800);
        };
        document.getElementById('wrong').onclick = () => { log.textContent += '错误'; };
        document.getElementById('take').onclick = () => {
          log.textContent += window.route.busy ? '抢跑' : '取货';
          window.route = {stage:'two', point:'drop'};
        };
        const canvas = document.querySelector('canvas');
        let dragging = false;
        canvas.onpointerdown = e => { dragging = e.clientX < innerWidth * 0.3; };
        canvas.onpointerup = e => {
          if (window.route.stage === 'two' && dragging && e.clientX > innerWidth * 0.7) {
            log.textContent += '交付';
            window.route = {stage:'two', done:true};
          }
          dragging = false;
        };
        </script></body>"""
    return plain.replace('</head>', block + '</head>').encode(), plain.encode()


def game(name, plans=None, dynamic=False):
    def data(value):
        return json.dumps(value, ensure_ascii=False).replace('<', r'\u003c')

    head = f'<script id="playable-stages" type="application/json">{data({"version": 1, "stages": STAGES})}</script>'
    if plans:
        spec = data({'version': 1, 'plans': plans})
        if dynamic:
            head += f'<script>setTimeout(() => window.__WB_AUTOPLAY__?.({spec}), 120)</script>'
        else:
            head += f'<script id="playable-autoplay" type="application/json">{spec}</script>'
    return (f'<!doctype html><head><meta charset="utf-8">{head}</head><body><p id="name">{name}</p>' + """
        <button id="collect">0</button>
        <p id="where"></p><p id="receipt">等待领取</p>
        <canvas style="position:fixed;left:0;top:50%;width:100%;height:45%"></canvas>
        <script>
        document.getElementById('where').textContent = window.__PLAYABLE_STAGE__ || 'full';
        const button = document.getElementById('collect'), receipt = document.getElementById('receipt');
        const canvas = document.querySelector('canvas');
        let dragging = false, moved = false, ready = false;
        button.onclick = () => {
          button.textContent = String(Number(button.textContent) + 1);
          setTimeout(() => receipt.textContent = '已领取', 150);
        };
        canvas.onpointerdown = e => {
          dragging = receipt.textContent === '已领取' && e.clientX < innerWidth * 0.3;
          canvas.setPointerCapture(e.pointerId);
        };
        canvas.onpointermove = e => {
          if (dragging && e.clientX > innerWidth * 0.35 && e.clientX < innerWidth * 0.65) moved = true;
        };
        canvas.onpointerup = e => {
          ready = dragging && moved && e.clientX > innerWidth * 0.7;
          dragging = false;
        };
        addEventListener('keyup', e => {
          if (ready && e.code === 'KeyD') receipt.textContent = '交付完成';
        });
        </script></body>""").encode()


def verify(browser, path):
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 900})
    page.set_default_timeout(8000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(path.as_uri())
    find = page.locator
    frame = page.frame_locator('#game-frame')
    collect = frame.locator('#collect')
    toggle, start = find('#autoplay-button'), find('#autoplay-start')
    status, goal = find('#autoplay-status'), find('#autoplay-goal')
    options, menu = find('#autoplay-options'), find('#autoplay-menu')

    def load(name, source):
        # Identical filename for distinct builds must not transfer the local recording.
        find('#file-input').set_input_files({'name': 'supply.html', 'mimeType': 'text/html', 'buffer': source})
        expect(frame.locator('#name')).to_have_text(name)
        expect(find('#pause-button')).to_be_enabled()
        expect(collect).to_have_text('0')

    def state(value):
        expect(status).to_have_attribute('data-state', value)

    def details(plan):
        options.click()
        expect(menu).to_be_visible()
        expect(goal).to_contain_text(plan['goal'])
        expect(goal.locator('b')).to_have_count(0)
        expect(find('#autoplay-steps li')).to_have_count(len(plan['steps']))
        expect(find('#autoplay-record')).to_be_visible()

    def launch():
        toggle.click()
        expect(menu).to_be_hidden()

    def no_script():
        toggle.click()
        expect(find('#autoplay-record')).to_be_visible()
        assert start.is_hidden() or start.is_disabled()

    def unchanged(source):
        with page.expect_download() as download:
            find('#export-game').click()
        assert Path(download.value.path()).read_bytes() == source

    scripted = game('主线', [MAIN, TIMEOUT])
    load('主线', scripted)
    before = live_frame(page)
    details(MAIN)
    start.click()
    state('done')
    assert not before.is_detached()
    expect(collect).to_have_text('1')
    expect(frame.locator('#receipt')).to_have_text('交付完成')
    launch()
    page.wait_for_timeout(250)
    expect(collect).to_have_text('1')
    assert not before.is_detached()
    unchanged(scripted)

    # Only the selected stage may run. A failed condition must stop the next tap.
    find('#scene-switch').click()
    find('#stage-list [data-stage=warehouse]').click()
    expect(frame.locator('#where')).to_have_text('warehouse')
    before = live_frame(page)
    launch()
    state('error')
    assert not before.is_detached()
    expect(collect).to_have_text('0')
    expect(frame.locator('#where')).to_have_text('warehouse')
    find('#scene-switch').click()
    find('#stage-list [data-stage=camp]').click()
    expect(frame.locator('#where')).to_have_text('camp')
    no_script()
    page.keyboard.press('Escape')

    # The real player has already opened the warehouse. Wait out the animation,
    # choose the nearest unfinished point, then follow the in-game stage change.
    preview, plain = route_game()
    load('跨场景', preview)
    before = live_frame(page)
    collect.click()
    launch()
    state('done')
    log = frame.locator('#log')
    expect(log).to_have_text('开局取货交付')
    launch()
    page.wait_for_timeout(550)
    expect(log).to_have_text('开局取货交付')
    assert not before.is_detached()
    unchanged(plain)

    # Registration can happen later than DOMContentLoaded, as with a Cocos scene.
    load('运行时', game('运行时', [DELAYED], dynamic=True))
    before = live_frame(page)
    expect(goal).to_contain_text(DELAYED['goal'])
    launch()
    expect(collect).to_have_text('1')
    find('#pause-button').click()
    state('paused')
    page.wait_for_timeout(1300)  # Longer than the delay between both taps.
    expect(collect).to_have_text('1')
    state('paused')
    find('#pause-button').click()
    state('running')
    # Trusted input takes over mid-wait. Continuing a legacy script must not
    # repeat the first tap, restart the frame or forget the user's own input.
    collect.click()
    state('stopped')
    page.wait_for_timeout(1300)
    expect(collect).to_have_text('2')
    launch()
    state('running')
    toggle.click()
    state('stopped')
    launch()
    state('done')
    expect(collect).to_have_text('3')
    assert not before.is_detached()

    # A trusted demonstration is bound to the source and the stage. It is
    # reusable after reload but never appended to the game's exported HTML.
    legacy = game('旧版')
    load('旧版', legacy)
    no_script()
    find('#autoplay-record').click()
    state('recording')
    collect.click()
    collect.click()
    expect(collect).to_have_text('2')
    toggle.click()
    state('saved')
    unchanged(legacy)
    page.reload()
    load('旧版', legacy)
    collect.click()
    before = live_frame(page)
    toggle.click()
    expect(menu).to_be_visible()
    expect(start).to_be_enabled()
    start.click()
    state('done')
    assert before.is_detached()
    expect(collect).to_have_text('2')
    find('#scene-switch').click()
    find('#stage-list [data-stage=camp]').click()
    expect(frame.locator('#where')).to_have_text('camp')
    no_script()
    page.keyboard.press('Escape')
    load('新版', game('新版'))
    no_script()

    def upload(plan):
        data = json.dumps({'version': 1, 'plans': [plan]}, ensure_ascii=False).encode()
        find('#autoplay-file').set_input_files({'name': 'test.json', 'mimeType': 'application/json', 'buffer': data})

    upload(dict(MAIN, steps=[{'action': 'eval', 'code': 'throw Error()'}]))
    state('error')
    expect(start).to_be_disabled()
    upload(DELAYED)
    state('saved')
    with page.expect_download() as download:
        find('#autoplay-export').click()
    assert json.loads(Path(download.value.path()).read_bytes()) == {'version': 1, 'plans': [DELAYED]}
    with page.expect_download() as download:
        find('#autoplay-preview').click()
    embedded = Path(download.value.path()).read_bytes()
    assert b'<!--wb-autoplay:start-->' in embedded and b'<!--wb-autoplay:end-->' in embedded
    assert b'playable-autoplay' in embedded
    if not menu.is_visible():
        toggle.click()
    start.click()
    expect(collect).to_have_text('1')
    find('#restart-button').click()
    state('idle')
    page.wait_for_timeout(1300)
    expect(collect).to_have_text('0')
    toggle.click()
    page.once('dialog', lambda dialog: dialog.accept())
    find('#autoplay-forget').click()
    expect(start).to_be_disabled()
    page.keyboard.press('Escape')
    page.reload()
    load('新版', embedded)
    before = live_frame(page)
    launch()
    state('done')
    expect(collect).to_have_text('2')
    assert not before.is_detached()
    unchanged(game('新版'))

    # An imported route and the embedded one remain independently selectable.
    load('变体', game('变体', [MAIN]))
    details(MAIN)
    upload(DELAYED)
    state('saved')
    source = find('#autoplay-source')
    expect(source).to_have_value('local')
    source.select_option('game')
    expect(goal).to_have_text(GOAL)
    start.click()
    state('done')
    expect(frame.locator('#receipt')).to_have_text('交付完成')
    assert not errors, errors
    page.close()
    print('PASS', path.name, 'autoplay, takeover, stage isolation, recording and export')


if __name__ == '__main__':
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(channel='chrome')
        try:
            for entry in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
                verify(chrome, entry)
        finally:
            chrome.close()

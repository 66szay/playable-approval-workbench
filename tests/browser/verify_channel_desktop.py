"""Check desktop service shortcuts and close guards with an offline WebView2 bridge."""

from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH
from verify_channel_builds import JOBS, parse_form, preset_library

BRIDGE = """(() => {
  if (window !== top) return;
  const pipe = window.chrome.webview = new EventTarget();
  const settings = {lite: location.pathname.endsWith('-lite.html')};
  window.actions = [];
  window.launches = [];
  window.navigation.addEventListener('navigate', event => {
    if (!event.destination.url.startsWith('playable-workbench:')) return;
    event.preventDefault();
    launches.push(event.destination.url);
  });
  const send = data => pipe.dispatchEvent(new MessageEvent('message', {data}));
  window.desktopStatus = status => send({type:'status', status, settings});
  pipe.postMessage = action => {
    actions.push(action);
    if (action === 'hello') queueMicrotask(() => desktopStatus('stopped'));
    if (action === 'edit') queueMicrotask(() => send({type:'draft', settings}));
  };
})()"""


def service_shortcuts(page):
    def press(key, expected=None):
        before = page.evaluate('actions.length')
        page.keyboard.press('Control+Alt+' + key)
        sent = page.evaluate('index => actions.slice(index)', before)
        assert sent == ([expected] if expected else []), (key, sent)

    press('x')
    press('r', 'start')
    page.evaluate("desktopStatus('starting')")
    press('r')
    page.evaluate("desktopStatus('running')")
    press('r', 'restart')
    editor = page.evaluate_handle("document.body.appendChild(document.createElement('textarea'))")
    editor.evaluate('element => element.focus()')
    press('x')
    press('r')
    editor.evaluate('element => element.remove()')
    page.locator('#ds-settings').click()
    expect(page.locator('#ds-dialog')).to_be_visible()
    press('x')
    press('r')
    page.locator('#ds-close').click()
    press('x', 'stop')
    page.evaluate("desktopStatus('stopping')")
    press('r')
    page.evaluate("desktopStatus('stopped')")
    press('x')
    assert page.evaluate('launches') == []


def exercise(browser, html, library):
    url = 'https://workbench.playable.invalid/' + html.name
    job = JOBS + '/desktop-1'
    calls, errors, prompts = [], [], []

    def intercept(route):
        req = route.request
        if req.url == url and req.method == 'GET':
            return route.fulfill(path=html, content_type='text/html')
        if req.url.startswith('http://127.0.0.1:43127/'):
            errors.append('Unexpected request to the HTML service')
            return route.abort()
        if req.url not in (JOBS, job):
            return route.abort()
        headers = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        }
        if req.method == 'OPTIONS':
            return route.fulfill(status=204, headers=headers)
        calls.append((req.method, req.url))
        assert not {'authorization', 'cookie', 'x-api-key', 'x-forward-web'} & req.all_headers().keys()
        if req.method == 'POST':
            assert parse_form(req) == {
                'engine': b'unity',
                'file': b'<canvas></canvas>',
                'preset': (library / 'unity_打包预设.json').read_bytes(),
            }
            return route.fulfill(status=202, json={'id': 'desktop-1'}, headers=headers)
        return route.fulfill(
            json={'id': 'desktop-1', 'status': 'queued', 'queuePosition': 2}, headers=headers
        )

    def decline(dialog):
        prompts.append(dialog.message)
        dialog.dismiss()

    with browser.new_context(offline=True, service_workers='block') as ctx:
        ctx.route('**/*', intercept)
        page = ctx.new_page()
        page.set_default_timeout(8000)
        page.add_init_script(BRIDGE)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('dialog', decline)
        page.goto(url)
        q = page.locator
        expect(q('#ds-bar')).to_have_attribute('data-status', 'stopped')
        service_shortcuts(page)
        q('#ds-channel').click()
        q('#ch-mode').select_option('unity')
        q('#ch-file').set_input_files(
            {'name': 'luna.html', 'mimeType': 'text/html', 'buffer': b'<canvas></canvas>'}
        )
        q('#ch-files').set_input_files(library)
        q('#ch-preset').select_option('fixture-unity')
        q('#ch-auth').select_option('anonymous')
        q('#ch-submit').click()
        expect(q('.ch-job')).to_contain_text('第 2 位')
        q('#ch-close').click()

        q('#ds-settings').click()
        q('#ds-edition').click()
        assert len(prompts) == 1 and '渠道' in prompts[0], prompts
        expect(q('#ds-dialog')).to_be_visible()
        assert 'edition' not in page.evaluate('actions')
        q('#ds-close').click()
        page.evaluate('window.workbenchRequestClose()')
        page.wait_for_function("actions.at(-1) === 'denyClose'")
        assert len(prompts) == 2 and '渠道' in prompts[1], prompts

        q('#ds-channel').click()
        expect(q('.ch-job')).to_have_attribute('data-state', 'queued')
        q('#ch-stop').click()
        expect(q('.ch-job')).to_have_attribute('data-state', 'paused')
        expect(q('#ch-stop')).to_be_hidden()
        q('#ch-close').click()
        q('#ds-settings').click()
        q('#ds-edition').click()
        page.wait_for_function("actions.at(-1) === 'edition'")
        page.evaluate('window.workbenchRequestClose()')
        page.wait_for_function("actions.at(-1) === 'allowClose'")
        assert len(prompts) == 2 and not errors, (prompts, errors)
        assert calls[0] == ('POST', JOBS) and set(calls[1:]) == {('GET', job)}, calls
        print(html.name, 'offline desktop service shortcuts, queue, close and edition guards passed')


if __name__ == '__main__':
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        folder = Path(tmp) / 'library'
        preset_library(folder)
        chrome = pw.chromium.launch(channel='chrome', headless=True)
        for workbench in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
            exercise(chrome, workbench, folder)
        chrome.close()

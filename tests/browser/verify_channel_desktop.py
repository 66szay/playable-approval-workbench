"""Check the desktop close and edition guards with an offline WebView2 bridge."""

from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH
from verify_channel_builds import JOBS, parse_form, preset_library

BRIDGE = """(() => {
  if (window !== top) return;
  const pipe = window.chrome.webview = new EventTarget();
  window.actions = [];
  pipe.postMessage = action => {
    actions.push(action);
    if (!['hello', 'edit'].includes(action)) return;
    const settings = {lite: location.pathname.endsWith('-lite.html')};
    const data = action === 'hello' ? {type:'status', status:'stopped', settings}
                                    : {type:'draft', settings};
    queueMicrotask(() => pipe.dispatchEvent(new MessageEvent('message', {data})));
  };
})()"""


def exercise(browser, html, library):
    url = 'https://workbench.playable.invalid/' + html.name
    job = JOBS + '/desktop-1'
    calls, errors, prompts = [], [], []

    def intercept(route):
        req = route.request
        if req.url == url and req.method == 'GET':
            return route.fulfill(path=html, content_type='text/html')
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
        print(html.name, 'offline desktop bridge, queue, close and edition guards passed')


if __name__ == '__main__':
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        folder = Path(tmp) / 'library'
        preset_library(folder)
        chrome = pw.chromium.launch(channel='chrome', headless=True)
        for workbench in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
            exercise(chrome, workbench, folder)
        chrome.close()

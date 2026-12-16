"""Submit standalone Cocos and Luna fixtures to an intercepted API in an offline context."""

import json
from email import policy
from email.parser import BytesParser
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH

JOBS = 'https://lsupload.iepose.cn/api/jobs'
KEY = 'lgf_fixture'
CHANNELS = {'cocos': 'appLovin', 'unity': 'unity'}


def archive(entries):
    buffer = BytesIO()
    with ZipFile(buffer, 'w', ZIP_DEFLATED) as z:
        for path, data in entries.items():
            z.writestr(path, data)
    return buffer.getvalue()


def preset_library(folder):
    index = []
    for engine, channel in CHANNELS.items():
        item = {'id': 'fixture-' + engine, 'name': '测试-' + engine, 'engine': engine}
        path = folder / 'presets' / item['id']
        path.mkdir(parents=True)
        index.append(item)
        config = {
            'packageName': 'old-name',
            'selectedChannels': [channel],
            'enableStartupOptimizer': engine == 'cocos',
            'compressBody': True,
        }
        preset = {**item, 'schemaVersion': 1, 'config': config, 'assets': {'storeLinkLogos': []}}
        (path / 'preset.json').write_text(json.dumps(preset), encoding='utf8')
    (folder / 'manifest.json').write_text(json.dumps({'schemaVersion': 1, 'presets': index}), encoding='utf8')


def parse_form(req):
    content_type = req.headers['content-type']
    header = f'Content-Type: {content_type}\r\n\r\n'.encode()
    message = BytesParser(policy=policy.default).parsebytes(header + req.post_data_buffer)
    return {
        part.get_param('name', header='content-disposition'): part.get_payload(decode=True)
        for part in message.iter_parts()
    }


def exercise(browser, workbench, folder, engine):
    # No preloaded game, permissions, sessions or directories for either source.
    channel = CHANNELS[engine]
    if engine == 'cocos':
        name, mime = 'web-mobile.zip', 'application/zip'
        source = archive({'index.html': b'<script src="main.js"></script>', 'main.js': b'void 0'})
    else:
        name, mime = 'luna.html', 'text/html'
        source = b'<!doctype html><title>Luna fixture</title><canvas></canvas>\r\n'
    package = '独立构建-' + engine
    job = JOBS + '/fixture-' + engine
    output = f'{engine}_{channel}.html'
    data = f'<!doctype html><title>{engine} fixture</title>'.encode()
    zipped = archive({output: data})
    calls, forms, errors = [], [], []

    def respond(route):
        req = route.request
        if not req.url.startswith(JOBS):
            return route.abort('internetdisconnected')
        headers = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
            'Access-Control-Allow-Headers': 'X-API-Key, X-Forward-Web, Content-Type',
        }
        if req.method == 'OPTIONS':
            return route.fulfill(status=204, headers=headers)
        calls.append((req.method, req.url))
        assert req.headers.get('x-api-key') == KEY and req.headers.get('x-forward-web') == '1'
        assert 'cookie' not in req.all_headers() and KEY not in req.url
        if req.url == JOBS and req.method == 'POST':
            forms.append(parse_form(req))
            return route.fulfill(json={'id': 'fixture-' + engine, 'status': 'queued'}, headers=headers)
        if req.url == job:
            result = {
                'id': 'fixture-' + engine,
                'status': 'done',
                'outputs': [{'name': output, 'size': len(data)}],
            }
            return route.fulfill(json=result, headers=headers)
        if req.url == job + '/archive':
            return route.fulfill(body=zipped, headers=headers, content_type='application/zip')
        return route.abort('internetdisconnected')

    with browser.new_context(offline=True, service_workers='block', accept_downloads=True) as ctx:
        ctx.route('https://**/*', respond)
        page = ctx.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.set_default_timeout(8000)
        page.goto(workbench.as_uri())
        loc = page.locator
        loc('[data-pj="empty"]').click()
        expect(loc('#export-game')).to_be_disabled()
        loc('[data-work=packages]').click()
        loc('#ch-open').click()
        loc('#ch-mode').select_option(engine)
        loc('#ch-file').set_input_files({'name': name, 'mimeType': mime, 'buffer': source})
        loc('#ch-files').set_input_files(folder)
        loc('#ch-preset').select_option('fixture-' + engine)
        expect(loc('#ch-preset option[value^="fixture-"]')).to_have_count(1)
        expect(loc('#ch-channels span')).to_have_count(1)
        loc('#ch-name').fill(package)
        loc('#ch-dest').select_option('browser')
        loc('#ch-key').fill(KEY)
        expect(loc('#ch-preview')).to_contain_text(package)
        assert not calls, calls
        with page.expect_download() as download:
            loc('#ch-submit').click()
        expect(loc('.ch-job')).to_have_count(1)
        expect(loc('.ch-job')).to_contain_text(package)
        expect(loc('.ch-job')).to_contain_text('已发起下载')
        expect(loc('#export-game')).to_be_disabled()
        log = loc('.ch-job .ch-log').text_content()
        assert sha256(source).hexdigest() in log and sha256(zipped).hexdigest() in log
        assert KEY not in loc('.ch-job').text_content()
        assert calls == [('POST', JOBS), ('GET', job), ('GET', job + '/archive')], calls
        assert len(forms) == 1
        form = forms[0]
        assert form['file'] == source and form['sourceName'].decode() == name
        assert form['engine'].decode() == engine and json.loads(form['channels']) == [channel]
        assert form['packageName'].decode() == package and form['forwardPassword'].decode() == KEY
        assert form['compressBody'] == b'true'
        if engine == 'cocos':
            assert form['enableStartupOptimizer'] == b'true'
        else:
            assert 'enableMeshOptimizer' not in form and 'enableStartupOptimizer' not in form
        assert download.value.suggested_filename == package + '.zip'
        with ZipFile(download.value.path()) as z:
            assert z.namelist() == [output] and z.read(output) == data

        # Same filename with different contents must not silently inherit the successful binding.
        if engine == 'cocos':
            invalid = archive({'index.html': data, 'variant.html': data})
            reason = '批量 HTML'
        else:
            invalid = b'<meta name="playcools-export-channel" content="unity">' + source
            reason = '已有渠道标记'
        loc('#ch-file').set_input_files({'name': name, 'mimeType': mime, 'buffer': invalid})
        expect(loc('#ch-preset')).to_have_value('')
        loc('#ch-preset').select_option('fixture-' + engine)
        loc('#ch-submit').click()
        expect(loc('#ch-message')).to_contain_text(reason)
        expect(loc('.ch-job')).to_have_count(1)
        assert len(calls) == 3, 'invalid build reached the service'
        assert not errors, errors
        print(workbench.name, engine, 'standalone source, preset, multipart, ZIP and invalid input passed')


if __name__ == '__main__':
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        fixtures = Path(tmp) / 'library'
        preset_library(fixtures)
        browser = pw.chromium.launch(channel='chrome', headless=True)
        for html in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
            for mode in CHANNELS:
                exercise(browser, html, fixtures, mode)
        browser.close()

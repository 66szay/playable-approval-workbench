"""Exercise standalone Cocos, Luna and raw HTML sources with an intercepted service."""

import json
from base64 import b64encode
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
USER = '测试用户'
KEY = '测试:fixture+only'
AUTHORIZATION = 'Basic ' + b64encode(f'{USER}:{KEY}'.encode()).decode()
CHANNELS = {'cocos': 'appLovin', 'unity': 'unity', 'html': 'unity'}


def archive(entries):
    buffer = BytesIO()
    with ZipFile(buffer, 'w', ZIP_DEFLATED) as z:
        for path, data in entries.items():
            z.writestr(path, data)
    return buffer.getvalue()


def preset_library(folder):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'private.json').write_text('{"private":true}', encoding='utf8')
    for engine, channel in CHANNELS.items():
        preset = {
            'format': 'osupload-forward-preset',
            'schemaVersion': 3,
            'id': 'fixture-' + engine,
            'name': '测试-' + engine,
            'engine': engine,
            'packageName': 'old-name',
            'channels': [channel],
            'enableStartupOptimizer': engine == 'cocos',
            'compressBody': True,
            'customJs': 'throw Error("preset code executed")',
            'uploadHost': 'https://unused.invalid',
            'opaque': {'version': 1},
        }
        contents = json.dumps(preset, ensure_ascii=False, indent=2) + '\r\n'
        (folder / f'{engine}_打包预设.json').write_bytes(contents.encode('utf-8-sig'))


def parse_form(req):
    content_type = req.headers['content-type']
    header = f'Content-Type: {content_type}\r\n\r\n'.encode()
    message = BytesParser(policy=policy.default).parsebytes(header + req.post_data_buffer)
    fields = {}
    for part in message.iter_parts():
        name = part.get_param('name', header='content-disposition')
        assert name not in fields, 'duplicate multipart field'
        fields[name] = part.get_payload(decode=True)
    return fields


def exercise(browser, workbench, folder, engine):
    # The same source and channel can be used for both kinds of HTML.
    if engine == 'cocos':
        name, mime = 'web-mobile.zip', 'application/zip'
        source = archive({'index.html': b'<script src="main.js"></script>', 'main.js': b'void 0'})
    else:
        name, mime = '示例.HTM', 'text/html'
        source = b'\xef\xbb\xbf<!doctype html><title>Original</title><canvas></canvas>\r\n'
    package = '独立构建-' + engine
    preset = (folder / f'{engine}_打包预设.json').read_bytes()
    job = JOBS + '/fixture-' + engine
    output = f'{engine}_{CHANNELS[engine]}.html'
    data = f'<!doctype html><title>{engine} fixture</title>'.encode()
    zipped = archive({output: data})
    calls, forms, errors = [], [], []
    reject = False

    def respond(route):
        req = route.request
        if req.url not in (JOBS, job, job + '/archive'):
            errors.append('unexpected outbound request')
            return route.abort('internetdisconnected')
        headers = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        }
        if req.method == 'OPTIONS':
            return route.fulfill(status=204, headers=headers)
        req_headers = req.all_headers()
        assert not {'cookie', 'x-api-key', 'x-forward-web'} & req_headers.keys()
        calls.append((req.method, req.url, req_headers.get('authorization')))
        if req.url == JOBS and req.method == 'POST':
            forms.append(parse_form(req))
            if reject:
                return route.fulfill(status=401, headers=headers)
            return route.fulfill(status=202, json={'id': 'fixture-' + engine}, headers=headers)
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
        page.set_default_timeout(10000)
        page.goto(workbench.as_uri())
        loc = page.locator
        loc('[data-pj="empty"]').click()
        expect(loc('#export-game')).to_be_disabled()
        loc('[data-work=packages]').click()
        loc('#ch-open').click()
        expect(loc('#ch-preset')).to_contain_text('YC')
        expect(loc('#ch-preset')).to_contain_text('合成希望')
        expect(loc('#ch-preset')).to_have_value('')
        expect(loc('#ch-auth')).to_have_value('')
        loc('#ch-mode').select_option('raw' if engine == 'html' else engine)
        loc('#ch-file').set_input_files({'name': name, 'mimeType': mime, 'buffer': source})
        if engine == 'html':
            old = json.dumps({'id': 'legacy', 'schemaVersion': 1, 'config': {}}).encode()
            loc('#ch-json').set_input_files(
                {'name': 'preset.json', 'mimeType': 'application/json', 'buffer': old}
            )
            expect(loc('#ch-errors')).to_contain_text('重新导出')
            expect(loc('#ch-submit')).to_be_disabled()
            loc('#ch-builtin').click()
            expect(loc('#ch-preset')).to_contain_text('YC')
            for label in ['YC', '合成希望']:
                loc('#ch-preset').select_option(label=label)
                expect(loc('#ch-channels span')).to_have_count(21)
            # An explicitly chosen JSON can be renamed and use a universal preset.
            preset = preset.replace(b'"engine": "html"', b'"engine": "universal"')
            loc('#ch-json').set_input_files(
                {'name': '迁移.json', 'mimeType': 'application/json', 'buffer': preset}
            )
        else:
            loc('#ch-files').set_input_files(folder)
        expect(loc('#ch-preset')).to_have_value('fixture-' + engine)
        expect(loc('#ch-preset option[value^="fixture-"]')).to_have_count(1)
        expect(loc('#ch-channels span')).to_have_count(1)
        loc('#ch-name').fill(package)
        loc('#ch-dest').select_option('browser')
        login = engine == 'unity'
        if login:
            loc('#ch-submit').click()
            expect(loc('#ch-message')).to_contain_text('请选择登录或匿名')
            loc('#ch-auth').select_option('login')
            loc('#ch-username').fill('bad:user')
            loc('#ch-password').fill(KEY)
            loc('#ch-submit').click()
            expect(loc('#ch-message')).to_contain_text('冒号')
            expect(loc('.ch-job')).to_have_count(0)
            loc('#ch-username').fill(USER)
        else:
            loc('#ch-auth').select_option('anonymous')
        expect(loc('#ch-preview')).to_contain_text(package)
        assert not calls, 'unexpected precheck'
        with page.expect_download() as download:
            loc('#ch-submit').click()
        expect(loc('.ch-job')).to_have_count(1)
        expect(loc('.ch-job')).to_contain_text(package)
        expect(loc('.ch-job')).to_contain_text('已发起下载')
        expect(loc('#export-game')).to_be_disabled()
        log = loc('.ch-job .ch-log').text_content()
        assert sha256(source).hexdigest() in log and sha256(preset).hexdigest() in log
        assert all(s not in loc('.ch-job').text_content() for s in [USER, KEY, AUTHORIZATION])
        assert calls == [
            ('POST', JOBS, AUTHORIZATION if login else None),
            ('GET', job, None),
            ('GET', job + '/archive', None),
        ]
        assert forms == [{'engine': engine.encode(), 'file': source, 'preset': preset}]
        assert download.value.suggested_filename == package + '.zip'
        assert download.value.path().read_bytes() == zipped

        # Reusing a filename with different bytes must not inherit the earlier binding.
        changed = archive({'index.html': data}) if engine == 'cocos' else source + b'\r\n'
        loc('#ch-file').set_input_files({'name': name, 'mimeType': mime, 'buffer': changed})
        expect(loc('#ch-preset')).to_have_value('')
        expect(loc('#ch-name')).to_have_value('')
        expect(loc('#ch-auth')).to_have_value('')
        expect(loc('#ch-username')).to_have_value('')
        expect(loc('#ch-password')).to_have_value('')
        expect(loc('#ch-submit')).to_be_disabled()
        assert len(calls) == 3

        if login:
            loc('#ch-preset').select_option('fixture-' + engine)
            loc('#ch-auth').select_option('login')
            loc('#ch-username').fill(USER)
            loc('#ch-password').fill(KEY)
            reject = True
            loc('#ch-submit').click()
            expect(loc('.ch-job').first).to_have_attribute('data-state', 'failed')
            expect(loc('#ch-stop')).to_be_hidden()
            expect(loc('#ch-auth')).to_have_value('login')
            assert calls[3:] == [('POST', JOBS, AUTHORIZATION)], 'retry or anonymous fallback'
            assert forms[1:] == [{'engine': engine.encode(), 'file': changed, 'preset': preset}]
            assert all(s not in loc('#ch-jobs').text_content() for s in [USER, KEY, AUTHORIZATION])
        if engine == 'html':
            # Submit only, then request a different id without a source or any credentials.
            loc('#ch-preset').select_option('fixture-html')
            loc('#ch-auth').select_option('anonymous')
            loc('#ch-submit-only').check()
            loc('#ch-submit').click()
            expect(loc('.ch-job').first).to_have_attribute('data-state', 'submitted')
            expect(loc('#ch-stop')).to_be_hidden()
            assert calls[3:] == [('POST', JOBS, None)]
            loc('#ch-mode').select_option('unity')
            loc('#ch-lookup summary').click()
            loc('#ch-job-id').fill('../wrong')
            loc('#ch-fetch').click()
            expect(loc('#ch-message')).to_contain_text('有效的任务编号')
            assert len(calls) == 4
            engine = 'existing-id'
            job = JOBS + '/fixture-' + engine
            loc('#ch-job-id').fill('fixture-' + engine)
            with page.expect_download() as external:
                loc('#ch-fetch').click()
            assert external.value.path().read_bytes() == zipped
            assert calls[4:] == [('GET', job, None), ('GET', job + '/archive', None)]
            engine = 'html'
        assert not errors, errors
        print(workbench.name, engine, 'presets, raw bytes, authentication, archive and binding passed')


if __name__ == '__main__':
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        fixtures = Path(tmp) / 'library'
        preset_library(fixtures)
        browser = pw.chromium.launch(channel='chrome', headless=True)
        for html in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
            for mode in CHANNELS:
                exercise(browser, html, fixtures, mode)
        browser.close()

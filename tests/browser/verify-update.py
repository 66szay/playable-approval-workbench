"""Exercise the bundled updater in a file:// tab using local release responses.

Usage: python verify-update.py path/to/playable-workbench.html [path/to/playable-workbench-lite.html]
Requires Playwright for Python and installed Google Chrome.
"""
import hashlib
import json
import re
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT


def digest(data):
    return hashlib.sha256(data).hexdigest()


def exercise(input_file):
    current = input_file.read_bytes()
    installed = re.search(rb'<meta name="playable-review-version" content="([\d.]+)">', current[:4096])[1].decode()
    marker = re.search(rb'<meta name="playable-review-edition" content="(full|lite)">', current[:4096])
    edition = marker[1].decode() if marker else 'full'
    lite = edition == 'lite'
    filename = 'playable-workbench-lite.html' if lite else 'playable-workbench.html'
    channel = 'liteSha256' if lite else 'sha256'
    other_edition = 'full' if lite else 'lite'
    config = json.loads((ROOT / 'src/release-config.json').read_text(encoding='utf-8'))
    assert installed == config['version']
    major, minor, _ = map(int, installed.split('.'))
    next_version = f'{major}.{minor + 1}.0'
    def fixture(variant):
        return (f'<!doctype html><meta name="playable-review-version" content="{next_version}">'
                f'<meta name="playable-review-edition" content="{variant}">'
                '<title>Updated workbench fixture</title>').encode()
    build = fixture(edition)
    mismatched = fixture(other_edition)
    repository = 'https://raw.githubusercontent.com/' + config['repository']
    main = repository + '/main/distribution/release.json'
    old = repository + f'/v{installed}/distribution/release.json'
    html = repository + f'/v{next_version}/distribution/{filename}'
    current_release = {'version': installed, 'sha256': digest(b'other edition'), channel: digest(current)}
    next_release = {'version': next_version, 'sha256': digest(fixture('full')), 'liteSha256': digest(fixture('lite'))}

    # Chromium disallows native writes below protected OS locations such as Windows AppData/Temp.
    with tempfile.TemporaryDirectory(dir=Path.cwd()) as folder, sync_playwright() as playwright:
        original = Path(folder) / 'my-workbench.html'
        original.write_bytes(current)
        # Allow writes only in this disposable Chrome profile; no user profile is opened.
        profile = Path(folder) / 'profile'
        preferences = profile / 'Default' / 'Preferences'
        preferences.parent.mkdir(parents=True)
        preferences.write_text(json.dumps({'profile': {'default_content_setting_values':
                                      {'file_system_write_guard': 1}}}), encoding='utf-8')
        ctx = playwright.chromium.launch_persistent_context(str(profile), offline=True, channel='chrome', accept_downloads=True)
        page = ctx.pages[0]
        calls = []
        responses = {main: current_release, old: current_release, html: build}

        def serve(route):
            req = route.request
            assert req.method == 'GET' and req.post_data is None
            assert 'referer' not in req.all_headers() and 'cookie' not in req.all_headers()
            assert req.url in responses, req.url
            calls.append(req.url)
            payload = responses[req.url]
            if payload is None:
                route.abort('internetdisconnected')
                return
            route.fulfill(body=payload if isinstance(payload, bytes) else json.dumps(payload),
                          headers={'Access-Control-Allow-Origin': '*',
                                   'Content-Type': 'text/plain' if isinstance(payload, bytes) else 'application/json'})

        page.route('https://raw.githubusercontent.com/**', serve)
        page.goto(original.as_uri())
        page.locator('#update-button').click()
        edition_info = page.locator('.update-meta:has(#update-current)')
        expect(edition_info).to_contain_text('精简版' if lite else '完整版')
        expect(page.locator('#update-current')).to_have_text('v' + installed)
        expect(page.locator('#workbench-update-dialog')).to_contain_text(config['repository'])
        status = page.locator('#update-status')
        if not config.get('checkOnStart'):
            assert not calls, 'Loading an offline workspace must not request a release'
            page.locator('#update-check').click()
        expect(status).to_have_text('当前已是最新版本。')
        assert calls == [main]
        responses[main] = {'version':'0.0.0', 'sha256':digest(b'old')}
        page.locator('#update-check').click()
        expect(status).to_have_text('本地版本高于 GitHub 发布版本。')
        expect(page.locator('#update-download')).to_be_hidden()
        responses[main] = None
        page.locator('#update-check').click()
        expect(status).to_contain_text('无法连接')
        responses[main] = {'version': 'vLATEST', 'sha256': ''}
        page.locator('#update-check').click()
        expect(status).to_contain_text('有效的版本号或 SHA-256')
        if lite:
            responses[main] = {'version': next_version, 'sha256': digest(fixture('full'))}
            page.locator('#update-check').click()
            expect(status).to_contain_text('缺少精简版 SHA-256')
            expect(page.locator('#update-download')).to_be_hidden()
        # A correctly hashed but mislabelled edition must not be downloaded.
        responses[main] = {**next_release, channel: digest(mismatched)}
        responses[html] = mismatched
        page.locator('#update-check').click()
        expect(page.locator('#update-button')).to_have_text('更新至 v' + next_version)
        assert html not in calls
        page.locator('#update-download').click()
        expect(status).to_contain_text('工作台类型不符')
        responses[main] = {**next_release, 'url':'https://example.invalid/ignored-test.html'}
        page.locator('#update-check').click()
        expect(status).to_contain_text('GitHub 已发布')
        responses[html] = b'changed after publishing'
        page.locator('#update-download').click()
        expect(status).to_contain_text('SHA-256 校验失败')
        responses[html] = build
        with page.expect_download() as wait_download:
            page.locator('#update-download').click()
        assert wait_download.value.suggested_filename == filename
        downloaded = Path(folder) / 'downloaded-workbench.html'
        wait_download.value.save_as(downloaded)
        assert downloaded.read_bytes() == build

        # A scripted drop gives Chrome a real native handle. Only the native picker selection is simulated.
        page.evaluate("""() => {
          const receive = async e => {
            e.preventDefault(); e.stopImmediatePropagation();
            if (e.type === 'drop') window.chosenHandle = await e.dataTransfer.items[0].getAsFileSystemHandle();
          };
          for (const event of ['dragenter','dragover','drop']) window.addEventListener(event, receive, true);
          window.showOpenFilePicker = async () => [window.chosenHandle];
        }""")
        cdp = ctx.new_cdp_session(page)
        for event in ['dragEnter','dragOver','drop']:
            cdp.send('Input.dispatchDragEvent', {'type':event, 'x':10, 'y':10, 'data': {
                'items':[], 'files':[str(original)], 'dragOperationsMask':1}})
        page.wait_for_function('() => !!window.chosenHandle')
        original.write_bytes(b'edited locally')
        page.locator('#update-replace').click()
        expect(status).to_contain_text('所选文件与当前版本原件不同')
        assert original.read_bytes() == b'edited locally'
        original.write_bytes(current)
        page.locator('#update-replace').click()
        expect(status).to_contain_text('新版已写入所选工作台文件')
        assert original.read_bytes() == build
        expect(page.locator('#update-button')).to_have_text('工作台已更新')
        page.locator('#update-close').click()
        expect(page.locator('#workbench-update-dialog')).to_be_hidden()
        page.reload()
        expect(page).to_have_title('Updated workbench fixture')
        ctx.close()
        print(f'PASS {edition}: file:// current, no downgrade, offline retry, invalid metadata, edition guard, tagged download, '
              'SHA-256 mismatch, picker replacement, original-file protection, GET-only release requests.')


if __name__ == '__main__':
    if len(sys.argv) not in (2,3):
        raise SystemExit(__doc__)
    for filename in sys.argv[1:]:
        exercise(Path(filename).resolve())

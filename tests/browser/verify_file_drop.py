"""Verify native OS file drops over the workbench and its sandboxed playable."""
import argparse
import base64
import hashlib
import io
import json
import tempfile
import zipfile
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame, native_drop


def exercise(page, tmp):
    cdp = page.context.new_cdp_session(page)
    filename = page.locator('#file-name')
    toast = page.locator('#toast')
    game = tmp / '试玩.htm'
    game.write_text('<button>first</button>', encoding='utf8')
    native_drop(cdp, page.locator('#stage-empty'), [game])
    expect(filename).to_have_text(game.name)
    expect(live_frame(page).get_by_text('first')).to_be_visible()
    page.locator('#note-text').fill('保留拖入前的草稿')

    media = io.BytesIO()
    Image.new('RGB', (16, 16), 'green').save(media, format='PNG')
    uri = 'data:image/png;base64,' + base64.b64encode(media.getvalue()).decode()
    zipped = tmp / '多入口.zip'
    with zipfile.ZipFile(zipped, 'w') as bundle:
        bundle.writestr('a.html', '<p>unused entry</p>')
        bundle.writestr('demo/b.html', f'<img id="art" src="{uri}"><p>selected entry</p>')
    native_drop(cdp, page.locator('#game-frame'), [zipped])
    expect(page.locator('#zip-entries')).to_be_visible()
    page.locator('#zip-entries button[value=cancel]').click()
    expect(filename).to_have_text(game.name)
    expect(page.locator('#note-text')).to_have_value('保留拖入前的草稿')
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    native_drop(cdp, page.locator('#game-frame'), [zipped])
    page.locator('#zip-entry').select_option('demo/b.html')
    page.locator('#zip-entries button[value=open]').click()
    expect(filename).to_have_text('b.html')
    expect(live_frame(page).get_by_text('selected entry')).to_be_visible()
    expect(page.locator('#history-select option')).to_have_count(2)

    png = tmp / 'art.png'
    Image.new('RGB', (16, 16), 'red').save(png)
    native_drop(cdp, page.locator('#game-frame'), [png])
    expect(toast).to_contain_text('格式')
    native_drop(cdp, page.locator('#game-frame'), [zipped, game])
    expect(toast).to_contain_text('每次拖入一个')
    expect(filename).to_have_text('b.html')
    page.locator('[data-work=assets]').click()
    page.locator('#group-image summary').click()
    card = page.locator('#image-cards .asset-card').first
    native_drop(cdp, card, [png])
    expect(page.locator('#asset-status')).to_contain_text('已替换 1 项')
    expect(page.locator('#history-select option')).to_have_count(2)
    native_drop(cdp, card, [game])
    expect(filename).to_have_text(game.name)
    expect(page.locator('#history-select option')).to_have_count(3)
    expect(page.locator('#file-drop-hint')).to_be_hidden()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 960})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(args.html.resolve().as_uri())
        exercise(page, Path(tmp))
        assert not errors, errors
        print(json.dumps({'htmlSha256': hashlib.sha256(args.html.read_bytes()).hexdigest(), 'offline': True,
                          'browser': browser.version, 'drops': ['empty workspace', 'running iframe', 'paused iframe',
                          'ZIP entry and cancel', 'invalid file', 'multiple files', 'asset replacement', 'HTML onto asset card'],
                          'pageErrors': errors}, ensure_ascii=False))
        browser.close()

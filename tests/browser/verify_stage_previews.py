"""Offline stage launch, isolated review notes, replay and export in both editions."""
import hashlib
import io
import json
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, APPROVAL_DEMO, read_export, live_frame


STAGES = [
    {'id': 'repair', 'name': '营地修复', 'description': '合成 <b>工具</b>'},
    {'id': 'travel', 'name': '公路旅行', 'description': '从修好的车开始'},
]
GAME = ("""<!doctype html><head><meta charset="utf-8">
<script type="application/json" id="playable-stages">""" +
        json.dumps({'version': 1, 'stages': STAGES}, ensure_ascii=False).replace('<', r'\u003c') +
        """</script><script>
const m = JSON.parse(document.getElementById('playable-stages').textContent);
const where = window.__PLAYABLE_STAGE__ ?? m.defaultStage ?? '';
let coins = where === 'travel' ? 9 : 0;
</script></head><body><button id="play">拾取</button><p id="state"></p><script>
function paint(){document.getElementById('state').textContent=(where||'full')+' '+coins}
document.getElementById('play').onclick=()=>{coins++;paint()};paint();
</script></body>""").encode()


def check(browser, workbench):
    lite = workbench.stem.endswith('-lite')
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 900})
    page.set_default_timeout(8000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(workbench.as_uri())
    find = page.locator
    game = page.frame_locator('#game-frame')
    state = game.locator('#state')
    toggle = find('#scene-switch')
    stages = find('#stage-list')
    package = io.BytesIO()
    shortcut = (b'<meta name="playable-stage-link" content="1">'
                b'<script>location.replace("../game.html#playable-stage=travel")</script>')
    with zipfile.ZipFile(package, 'w') as archive:
        archive.writestr('试玩.html', GAME)
        archive.writestr('index.html', shortcut)
        for stage in STAGES:
            archive.writestr('stage-previews/' + stage['id'] + '.stage.html', '<a>阶段</a>')
    find('#file-input').set_input_files({
        'name': '验收.zip', 'mimeType': 'application/zip', 'buffer': package.getvalue(),
    })
    expect(state).to_have_text('full 0')
    expect(find('#pause-button')).to_be_enabled()
    expect(find('#pkg-count')).to_have_text('1 个')
    toggle.click()
    expect(stages.locator('button')).to_have_count(2)
    expect(stages).to_contain_text('合成 <b>工具</b>')
    expect(stages.locator('b')).to_have_count(0)
    expect(find('#stage-export')).to_be_hidden()
    stages.locator('[data-stage=travel]').click()
    expect(state).to_have_text('travel 9')
    game.locator('#play').click()
    expect(state).to_have_text('travel 10')
    find('#restart-button').click()
    expect(state).to_have_text('travel 9')
    expect(find('#scene-label')).to_have_text('公路旅行')
    expect(find('#timeline-play')).to_be_enabled()
    toggle.click()
    expect(stages.locator('[data-stage=travel]')).to_have_attribute('aria-pressed', 'true')
    find('#scene-list button').last.click()
    expect(find('#scene-label')).to_contain_text('回看')
    toggle.click()
    find('#scene-live').click()
    expect(find('#scene-label')).to_have_text('公路旅行')
    if lite:
        find('#brush-button').click()
    find('#note-text').fill('方向指示')
    find('#add-note').click()
    if lite:
        find('#close-note').click()
    bundle = read_export(page)
    session = bundle['sessions'][0]
    assert session['source']['sha256'] == hashlib.sha256(GAME).hexdigest()
    note = next(row for row in session['records'] if row['kind'] == 'annotation')
    assert note['stage']['id'] == 'travel'
    toggle.click()
    with page.expect_download() as result:
        find('#stage-export').click()
    with TemporaryDirectory() as directory:
        saved = Path(directory) / 'travel.standalone.html'
        result.value.save_as(saved)
        copy = browser.new_page(offline=True)
        copy.goto(saved.as_uri())
        expect(copy.locator('#state')).to_have_text('travel 9')
        copy.close()
        with page.expect_download() as normal:
            find('#export-game').click()
        assert Path(normal.value.path()).read_bytes() == GAME
        toggle.click()
        stages.locator('[data-stage=repair]').click()
        expect(state).to_have_text('repair 0')
        expect(find('#pause-button')).to_be_enabled()
        toggle.click()
        expect(find('#scene-list')).not_to_contain_text('方向指示')
        find('#scene-restart').click()
        expect(state).to_have_text('full 0')
        find('#file-input').set_input_files(saved)
        expect(state).to_have_text('travel 9')
        expect(find('#pause-button')).to_be_enabled()
        toggle.click()
        find('#scene-restart').click()
        expect(state).to_have_text('full 0')
    before = live_frame(page)
    find('#file-input').set_input_files({'name': 'repair.stage.html', 'mimeType': 'text/html', 'buffer': b'<a>'})
    expect(find('#toast')).to_contain_text('阶段快捷入口')
    assert not before.is_detached()
    find('#file-input').set_input_files({'name': 'index.html', 'mimeType': 'text/html', 'buffer': shortcut})
    expect(find('#toast')).to_contain_text('失败 · 这是阶段快捷入口')
    assert not before.is_detached()
    find('#file-input').set_input_files(APPROVAL_DEMO)
    expect(game.locator('#score')).to_have_text('0')
    toggle.click()
    expect(find('#scene-stages')).to_be_hidden()
    assert not errors, errors
    page.close()
    print('PASS', workbench.name, 'offline stage previews')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        for workbench in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
            check(browser, workbench)
        browser.close()

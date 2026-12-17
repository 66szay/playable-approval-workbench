"""Exercise the standalone Lite editor and its exported game offline in Chrome."""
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

from review_test_support import ROOT, WORKBENCH, live_frame, native_drop, read_export
from verify_brush import drag


LITE = WORKBENCH.with_name('playable-workbench-lite.html')
SUPPLY = ROOT / 'src/skills/playable-parameter-shell/assets/supply.html'
REVIEW_KEY = 'playable-review.workspace.v1'
ADVANCED = ('#hierarchy-panel', '#review-pane', '#materials-pane', '#journal-panel', '.metrics',
            '#world-toggle', '#world-overlay', '#pick-button', '#copy-summary',
            '[data-work=review]', '[data-work=materials]', '[data-tool]')


def badge(rgb):
    stream = io.BytesIO()
    Image.new('RGB', (32, 32), rgb).save(stream, 'PNG')
    return stream.getvalue()


def fixture():
    # Embed one replaceable PNG in the ordinary supply tutorial so that a single
    # export must preserve both the live parameter and the staged resource.
    uri = 'data:image/png;base64,' + base64.b64encode(badge('#215947')).decode()
    image = f'<img id="badge" src="{uri}" alt="补给标记" style="border-radius:50%;margin-bottom:12px">'
    return SUPPLY.read_text(encoding='utf8').replace('<main>', '<main>' + image).encode()


def screen(page, out, name):
    if out:
        page.screenshot(path=out / (name + '.png'), full_page=True)


def check_ui(page, pane):
    expect(page.locator(f'[data-work={pane}]')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator(f'#{pane}-pane')).to_be_visible()
    for other in {'params', 'assets', 'packages', 'codex'} - {pane}:
        expect(page.locator(f'#{other}-pane')).to_be_hidden()
    assert page.locator('#assets-pane #params-fields').count() == 0
    visible = page.locator('[data-work]:visible').evaluate_all('items => items.map(el=>el.dataset.work)')
    assert sorted(visible) == ['assets', 'codex', 'packages', 'params'], visible
    exposed = page.locator(','.join(ADVANCED)).evaluate_all(
        'els=>els.filter(el=>el.getClientRects().length && getComputedStyle(el).visibility!=="hidden")'
        '.map(el=>el.id || el.className || el.outerHTML.slice(0,80))')
    assert not exposed, exposed
    overflow = page.evaluate('document.documentElement.scrollWidth - innerWidth')
    assert overflow <= 1, (page.viewport_size, pane, overflow)
    if page.viewport_size['width'] <= 768:
        stage = page.locator('.stage').bounding_box()
        settings = page.locator('.lite-settings').bounding_box()
        assert min(stage['width'], settings['width']) > page.viewport_size['width'] * .95, (stage, settings)
        assert settings['y'] >= stage['y'] + stage['height'] - 1, (stage, settings)
    for selector in ('#import-button', '#export-game', '#theme-button', '#aspect-ratio', '#pause-button',
                     '#brush-button', '#export-button'):
        control = page.locator(selector)
        expect(control).to_be_visible()
        box = control.bounding_box()
        assert box['x'] >= -1 and box['x'] + box['width'] <= page.viewport_size['width'] + 1, (selector, box)


def click_collect(page):
    collect = page.frame_locator('#game-frame').locator('#collect')
    expect(collect).to_be_visible()
    page.locator('#game-frame').scroll_into_view_if_needed()
    page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))')
    # Playwright's frame locator click uses logical pixels on a CSS-scaled iframe.
    # Dispatch a real mouse click at the displayed point in the outer viewport.
    box = page.locator('#game-frame').bounding_box()
    x, y = collect.evaluate("""el => {
        const r = el.getBoundingClientRect();
        return [(r.x+r.width/2)/innerWidth,(r.y+r.height/2)/innerHeight];
    }""")
    page.mouse.click(box['x'] + x*box['width'], box['y'] + y*box['height'])


def claim(page, total):
    click_collect(page)
    expect(page.frame_locator('#game-frame').locator('#total')).to_have_text(str(total))


def verify_annotations(page, out):
    brush = page.locator('#brush-button')
    note = page.locator('#note-text')
    layer, shape = page.locator('#brush-layer'), page.locator('#brush-shape')
    undo = page.locator('#brush-undo')
    expect(note).to_be_hidden()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    brush.click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    expect(layer).to_be_visible()
    expect(note).to_be_visible()
    expect(page.locator('#add-note')).to_be_visible()
    shape.select_option('rect')
    drag(page, layer, (.20,.52), (.80,.65))
    expect(undo).to_be_enabled()
    page.keyboard.press('Control+z')
    expect(undo).to_be_disabled()
    expect(page.locator('#brush-save')).to_be_disabled()
    drag(page, layer, (.30,.55), (.70,.63))
    note.fill('按钮可以再大一些')
    screen(page, out, 'lite-brush')
    page.locator('#brush-save').click()
    expect(note).to_have_value('')
    expect(undo).to_be_disabled()
    note.fill('补给数值建议改为五')
    page.locator('#add-note').click()
    expect(note).to_have_value('')
    # The third annotation is still on the canvas when the user exports.
    shape.select_option('circle')
    drag(page, layer, (.37,.42), (.63,.54))
    expect(undo).to_be_enabled()
    note.fill('领取数字需要醒目些')
    data = read_export(page)
    assert data['schemaVersion'] == 1
    session = next(s for s in data['sessions'] if s['id'] == data['activeSessionId'])
    assert session['source']['name'].endswith('supply.html'), session['source']
    assert not session.get('events') and not session.get('performance')
    rows = [r for r in session['records'] if r.get('kind') == 'annotation']
    assert [row['text'] for row in rows] == ['按钮可以再大一些', '补给数值建议改为五', '领取数字需要醒目些']
    assert not rows[1].get('drawing')
    for row, kind in [(rows[0],'rect'), (rows[2],'ellipse')]:
        drawing = row['drawing']
        assert drawing['space'] == 'normalized-viewport'
        assert [stroke['shape'] for stroke in drawing['strokes']] == [kind]
        points = drawing['strokes'][0]['points']
        assert len(points) == 2 and all(0 <= n <= 1 for xy in points for n in xy)
    if out:
        (out/'lite-review.json').write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n',encoding='utf8')
    if layer.is_visible():
        brush.click()
    expect(note).to_be_hidden()
    return {'schemaVersion':1,'autoPause':True,'ctrlZ':True,'records':len(rows),
            'drawingWithText':True,'textOnly':True,'pendingInkIncluded':True}


def verify(page, html, tmp, out):
    page.goto(html.as_uri())
    assert page.evaluate('window.reviewPackage.edition') == 'lite'
    assert not page.evaluate('key=>localStorage.getItem(key)', REVIEW_KEY)
    page.evaluate("""() => {
        window.received = {};
        addEventListener('message', e => {
            if (e.source!==document.querySelector('#game-frame')?.contentWindow || !e.data?.type) return;
            const type=e.data.type;
            received[type]=(received[type] || 0)+1;
        });
    }""")
    expect(page.locator('#project-new')).to_be_visible()
    page.locator('[data-pj=empty]').click()
    check_ui(page, 'params')
    expect(page.locator('#export-game')).to_be_disabled()
    screen(page, out, 'lite-empty')
    page.locator('#skill-guide-button').click()
    expect(page.locator('#skill-guide')).to_be_visible()
    page.keyboard.press('Escape')
    page.locator('#try-example').click()
    field = page.locator('.param-item[data-path="supply.perClaim"] input[type=number]')
    expect(field).to_have_value('2')
    claim(page, 2)
    source = tmp / '补给站.html'
    source.write_bytes(fixture())
    page.locator('#file-input').set_input_files(source)
    expect(page.frame_locator('#game-frame').locator('#badge')).to_be_visible()
    expect(field).to_have_value('2')
    check_ui(page, 'params')
    claim(page, 2)
    field.fill('5')
    field.press('Tab')
    expect(page.locator('#params-status')).to_contain_text('已应用')
    claim(page, 7)
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    check_ui(page, 'params')
    click_collect(page)
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    expect(page.frame_locator('#game-frame').locator('#total')).to_have_text('7')
    page.locator('#theme-button').click()
    page.locator('#theme-menu [data-theme=paper]').click()
    expect(page.locator('html')).to_have_attribute('data-theme', 'paper')
    page.locator('#aspect-ratio').select_option('custom')
    for key, value in [('width', '390'), ('height', '844')]:
        dimension = page.locator('#viewport-' + key)
        dimension.fill(value)
        dimension.press('Enter')
    live_frame(page).wait_for_function('innerWidth===390 && innerHeight===844', polling=50)
    screen(page, out, 'lite-params')
    page.locator('[data-work=assets]').click()
    check_ui(page, 'assets')
    if not page.locator('#group-image').evaluate('el=>el.open'):
        page.locator('#group-image summary').click()
    card = page.locator('#image-cards .asset-card')
    expect(card).to_have_count(1)
    replacement = badge('#d95548')
    with page.expect_file_chooser() as fc:
        card.get_by_role('button', name='替换', exact=True).click()
    fc.value.set_files({'name':'badge.png', 'mimeType':'image/png', 'buffer':replacement})
    expect(page.locator('#asset-apply')).to_be_enabled()
    # Switching between tabs must not restart the preview or lose a pending change.
    page.locator('[data-work=params]').click()
    expect(field).to_have_value('5')
    expect(page.frame_locator('#game-frame').locator('#total')).to_have_text('7')
    page.locator('[data-work=assets]').click()
    expect(page.locator('#asset-apply')).to_be_enabled()
    page.locator('#asset-apply').click()
    modified = 'data:image/png;base64,' + base64.b64encode(replacement).decode()
    expect(page.frame_locator('#game-frame').locator('#badge')).to_have_attribute('src', modified)
    check_ui(page, 'assets')
    screen(page, out, 'lite-assets')
    page.locator('[data-work=params]').click()
    expect(field).to_have_value('5')
    claim(page, 5)
    with page.expect_download() as downloaded:
        page.locator('#export-game').click()
    variant = tmp / 'variant.html'
    downloaded.value.save_as(variant)
    standalone = page.context.new_page()
    standalone.goto(variant.as_uri())
    expect(standalone.locator('#badge')).to_have_attribute('src', modified)
    standalone.locator('#collect').click()
    expect(standalone.locator('#total')).to_have_text('5')
    assert standalone.locator('#game-frame').count() == 0
    standalone.close()

    for width in [320, 390, 768, 1024]:
        page.set_viewport_size({'width':width, 'height':844})
        for pane in ('assets', 'packages', 'codex', 'params'):
            page.locator(f'[data-work={pane}]').click()
            check_ui(page, pane)
        expect(field).to_have_value('5')
        if width == 390:
            screen(page, out, 'lite-mobile')
            claim(page, 10)
    # A fresh ZIP import must not inherit the previous playable's parameter overrides.
    page.set_viewport_size({'width':1440, 'height':960})
    bundle = tmp / 'new.zip'
    with zipfile.ZipFile(bundle, 'w') as z:
        z.writestr('demo/supply.html', SUPPLY.read_bytes())
    native_drop(page.context.new_cdp_session(page), page.locator('#game-frame'), [bundle])
    expect(field).to_have_value('2')
    claim(page, 2)
    check_ui(page, 'params')
    review = verify_annotations(page, out)
    # Static games must not inherit editable settings from the previous game.
    page.locator('#file-input').set_input_files({
        'name':'plain.html', 'mimeType':'text/html', 'buffer':b'<p>Plain game</p>'
    })
    expect(page.locator('#params-status')).to_contain_text('未报告')
    expect(page.locator('#params-fields')).to_be_empty()
    expect(page.frame_locator('#game-frame').get_by_text('Plain game')).to_be_visible()
    messages = page.evaluate('received')
    assert messages.get('ready') and messages.get('params'), messages
    assert not {'tree', 'inspection', 'metrics', 'event', 'worldView'}.intersection(messages), messages
    assert page.evaluate('key=>localStorage.getItem(key)', REVIEW_KEY) is None
    page.reload()
    assert page.evaluate('key=>localStorage.getItem(key)', REVIEW_KEY) is None
    return {'visibleTabs':['params','assets','packages','codex'], 'quickStartExample':True,
            'htmlImport':True, 'zipDrop':True, 'pauseResume':True,
            'liveRewardTotal':7, 'pendingAssetSurvivesTabSwitch':True, 'standaloneReward':5,
            'standaloneReplacementPng':True, 'customResolution':[390,844], 'changedTheme':True,
            'layoutWidths':[320,390,768,1024,1440], 'stackedFullWidth':[320,390,768],
            'reviewDraftWritten':False,
            'emptyParameterState':True, 'previewMessages':messages, 'review':review}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--html',type=Path,default=LITE)
    parser.add_argument('--out',type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True,exist_ok=True)
    html = args.html.resolve()
    with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        context = browser.new_context(offline=True,viewport={'width':1440,'height':960})
        errors = []
        context.on('weberror',lambda e:errors.append(str(e.error)))
        page = context.new_page()
        page.set_default_timeout(10000)
        try:
            result = verify(page, html, Path(temp), args.out)
            assert not errors, errors
            result.update(offline=True, browser=browser.version, pageErrors=errors,
                          sha256=hashlib.sha256(html.read_bytes()).hexdigest())
            report = json.dumps(result, ensure_ascii=False, indent=2)
            print(report)
            if args.out:
                (args.out/'verification.json').write_text(report+'\n',encoding='utf8')
        finally:
            browser.close()

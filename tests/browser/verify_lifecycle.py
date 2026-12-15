"""Replay, switch and close without a host reload in both offline editions."""
import hashlib
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import APPROVAL_DEMO, WORKBENCH, live_frame, read_export


def choose(page, button, source):
    with page.expect_file_chooser() as picker:
        page.locator(button).click()
    picker.value.set_files(source)


def verify(browser, path, lite):
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 930})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(8000)
    page.goto(path.as_uri())
    page.evaluate('window.sameWorkbench = true')
    actions = page.locator('#game-actions')
    expect(actions).to_be_hidden()
    choose(page, '#stage-import', APPROVAL_DEMO)
    expect(actions).to_be_visible()
    frame = page.frame_locator('#game-frame')
    score = frame.locator('#score')
    expect(score).to_have_text('0')
    first = live_frame(page)
    page.locator('[data-work=params]').click()
    points = page.locator('[data-path="reward.points"] input[type=number]').first
    points.fill('7')
    points.press('Tab')
    expect(page.locator('#params-status')).to_contain_text('已应用')
    frame.locator('#collect').click()
    expect(score).to_have_text('7')
    if not lite:
        page.locator('[data-work=review]').click()
    expect(page.locator('#timeline-prev')).to_be_enabled()
    page.locator('#brush-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    page.locator('#note-text').fill('重玩前的批注')
    page.locator('#add-note').click()
    page.locator('#timeline-prev').click()
    expect(page.locator('#timeline-screen')).to_be_visible()
    page.locator('#restart-button').click()
    expect(score).to_have_text('0')
    assert first.is_detached()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    expect(page.locator('#timeline-screen')).to_be_hidden()
    expect(page.locator('#timeline-marks option')).to_have_count(1)
    expect(page.locator('#frame-wrap > #brush-layer')).to_have_count(1)
    expect(page.locator('#brush-layer')).to_be_hidden()
    frame.locator('#collect').click()
    expect(score).to_have_text('7')
    if not lite:
        history = page.locator('#history-select')
        expect(history.locator('option')).to_have_count(2)
        history.select_option(index=1)
    else:
        # Cancel must keep both the unsaved notes and the tuned game.
        expect(page.locator('#note-count')).to_have_text('已记 1 条')
    warnings = []

    def cancel(dialog):
        warnings.append(dialog.message)
        dialog.dismiss()

    page.once('dialog', cancel)
    page.locator('#close-game').click()
    assert len(warnings) == 1 and '试玩修改' in warnings[0], warnings
    expect(score).to_have_text('7')
    with page.expect_download() as downloaded:
        page.locator('#export-game').click()
    assert b'review-params-values' in Path(downloaded.value.path()).read_bytes()
    if lite:
        page.once('dialog', cancel)
        page.locator('#close-game').click()
        assert len(warnings) == 2 and '批注' in warnings[1], warnings
    bundle = read_export(page)
    assert any(r.get('text') == '重玩前的批注' for r in bundle['sessions'][0]['records'])

    page.locator('[data-work=packages]').click()
    page.locator('#pkg-check').click()
    digest = hashlib.sha256(APPROVAL_DEMO.read_bytes()).hexdigest()[:16]
    expect(page.locator('#pkg-subject')).to_contain_text(digest)
    page.keyboard.press('Escape')
    page.locator('[data-work=params]').click()
    # Re-selecting the identical file starts a clean run with its original values.
    second = live_frame(page)
    choose(page, '#switch-game', APPROVAL_DEMO)
    expect(score).to_have_text('0')
    assert second.is_detached()
    expect(points).to_have_value('2')
    frame.locator('#collect').click()
    expect(score).to_have_text('2')
    choose(page, '#switch-game', {'name': 'bad.html', 'mimeType': 'text/html', 'buffer': b'bad'})
    expect(page.locator('#toast')).to_contain_text('HTML')
    expect(score).to_have_text('2')

    plain = {'name': 'next.html', 'mimeType': 'text/html', 'buffer': b'<button id="next">next</button>'}
    choose(page, '#switch-game', plain)
    expect(frame.locator('#next')).to_be_visible()
    expect(page.locator('#params-fields')).to_be_empty()
    expect(page.locator('#pkg-list')).to_contain_text('next.html')
    expect(page.locator('#timeline-play')).to_be_enabled()
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    for width in (320, 390, 1000):
        page.set_viewport_size({'width': width, 'height': 844})
        page.locator('#aspect-ratio').select_option('custom')
        for button in actions.locator('button').all():
            expect(button).to_be_visible()
            box = button.bounding_box()
            assert box['x'] >= -1 and box['x'] + box['width'] <= width + 1, (width, box)
    page.set_viewport_size({'width': 1440, 'height': 930})
    page.locator('#aspect-ratio').select_option('portrait')

    # An earlier file read finishing late cannot reopen a closed package.
    page.evaluate("""() => {
        const original = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function() {
            File.prototype.arrayBuffer = original;
            return new Promise(resolve => {
                window.finishRead = () => resolve(original.call(this));
            });
        };
    }""")
    page.locator('#file-input').set_input_files(APPROVAL_DEMO)
    page.wait_for_function('!!window.finishRead')
    page.locator('#timeline-play').click()
    expect(page.locator('#timeline-screen')).to_be_visible()
    page.locator('#close-game').click()
    page.evaluate('finishRead()')
    page.wait_for_timeout(200)
    expect(actions).to_be_hidden()
    expect(page.locator('#timeline')).to_be_hidden()
    expect(page.locator('#timeline-screen')).to_be_hidden()
    expect(page.locator('#timeline-seek')).to_be_disabled()
    expect(page.locator('body[data-replay]')).to_have_count(0)
    expect(page.locator('#stage-empty')).to_be_visible()
    expect(page.locator('#game-frame')).to_have_count(0)
    expect(page.locator('#export-game')).to_be_disabled()
    expect(page.locator('#pause-button')).to_be_disabled()
    expect(page.locator('#pkg-count')).to_have_text('0 个')
    expect(page.locator('#pkg-check')).to_be_disabled()
    expect(page.locator('#workspace-name')).to_have_value('')
    if lite:
        expect(page.locator('#export-button')).to_be_disabled()
    else:
        expect(page.locator('#export-button')).to_be_enabled()
        expect(page.locator('#history-select option')).to_have_count(4)
        expect(page.locator('.tree-item')).to_have_count(0)
        assert read_export(page)['sessions'][0]['endedAt']
    choose(page, '#stage-import', APPROVAL_DEMO)
    expect(points).to_have_value('2')
    expect(score).to_have_text('0')
    assert page.evaluate('window.sameWorkbench')
    assert not errors, errors
    page.close()
    return {'restartValue': 7, 'freshImportValue': 2, 'cancelWarnings': warnings,
            'approvalSha256Prefix': digest, 'staleReadCancelled': True,
            'restartAndCloseFromPlayback': True, 'pageErrors': errors}


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        try:
            result = {'full': verify(browser, WORKBENCH, False),
                      'lite': verify(browser, WORKBENCH.with_name('playable-workbench-lite.html'), True)}
            print(json.dumps(result, ensure_ascii=False))
        finally:
            browser.close()

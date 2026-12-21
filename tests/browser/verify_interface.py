"""Offline front-end layout and interaction checks for both shipped workbenches."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from review_test_support import WORKBENCH, APPROVAL_DEMO

WIDTHS = (320, 360, 390, 480, 630, 768, 860, 861, 921, 1024, 1120, 1151, 1280, 1440, 1920)


def check(browser, html, out):
    lite = html.stem.endswith('-lite')
    page = browser.new_page(offline=True, viewport=dict(width=1440, height=900))
    page.set_default_timeout(6000)
    find = page.locator
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.goto(html.as_uri())
    metrics = {}

    def snap(name):
        if out:
            page.screenshot(path=out / (name + ('-lite' if lite else '') + '.png'))

    def measure(mode, width):
        page.set_viewport_size(dict(width=width, height=900 if width >= 1280 else 844))
        dims = page.evaluate("""async () => {
          await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
          const items = [...document.querySelectorAll(
            '.masthead button, #stage-empty button, #game-actions button, .stage-edit-tools button, ' +
            '.work-tabs button, #aspect-ratio, .tree-actions button, #viewport-size input, .stage-controls button, ' +
            '#brush-tools select, #brush-color'
          )].filter(el => el.getClientRects().length);
          const clipped = [];
          for (const el of items) {
            const r = el.getBoundingClientRect();
            const panel = el.closest('.panel, .lite-settings, .masthead').getBoundingClientRect();
            const id = el.id || el.dataset.tool || el.dataset.work || el.dataset.pj;
            if (r.left < panel.left-1 || r.right > panel.right+1 || r.width < 20 || r.height < 22)
              clipped.push(id);
            for (const other of items.slice(items.indexOf(el)+1)) {
              const s = other.getBoundingClientRect();
              if (Math.min(r.right,s.right)-Math.max(r.left,s.left) > 2 &&
                  Math.min(r.bottom,s.bottom)-Math.max(r.top,s.top) > 2)
                clipped.push([id,other.id || other.dataset.work]);
            }
          }
          const box = s => document.querySelector(s).getBoundingClientRect();
          return {overflow: document.documentElement.scrollWidth - innerWidth, clipped,
                  header:box('.masthead').height, preview:box('#stage-well').height,
                  frame:document.querySelector('#game-frame')?.getBoundingClientRect().height};
        }""")
        metrics.setdefault(mode, {})[width] = dims
        if dims['overflow'] > 1 or dims['clipped']:
            errors.append((mode, width, dims))
            snap(f'{mode}-{width}-problem')

    try:
        expect(find('#pj-recent button').first).to_be_visible()
        snap('launch')
        for width in WIDTHS:
            measure('launch', width)
            if width == 390:
                snap('mobile')
        page.set_viewport_size(dict(width=1440, height=900))
        find('#project-open').hover()
        expect(find('#control-hint')).to_contain_text('工程目录')
        snap('hint')
        page.mouse.move(0, 0)
        expect(find('#control-hint')).to_be_hidden()
        for trigger, dialog in [('project-new', 'pj-dialog'), ('library-open', 'knowledge'),
                                ('skill-guide-button', 'skill-guide'), ('location-open', 'export-settings'),
                                ('update-button', 'workbench-update-dialog')]:
            find('#' + trigger).click()
            expect(find('#' + dialog)).to_be_visible()
            snap(dialog)
            if dialog == 'skill-guide':
                find('#skill-guide header select').select_option(index=4)
                expect(find('#skill-guide h3:focus')).to_be_visible()
            page.keyboard.press('Escape')
            expect(find('#' + dialog)).to_be_hidden()
        find('#file-input').set_input_files(APPROVAL_DEMO)
        expect(find('#pause-button')).to_be_enabled()
        frame = page.frame_locator('#game-frame')
        frame.locator('body').evaluate("el => el.dataset.previewTest='active'")
        page.mouse.move(0, 0)
        snap('review')
        focus = find('#focus-stage')
        before = find('#stage-well').bounding_box()
        focus.click()
        expect(find('#inspector-panel')).to_be_hidden()
        expect(find('#timeline')).to_be_hidden()
        assert find('#stage-well').bounding_box()['height'] > before['height']
        snap('focus')
        page.keyboard.press('Escape')
        expect(focus).to_have_attribute('aria-pressed', 'false')
        expect(find('#inspector-panel')).to_be_visible()
        assert find('#stage-well').bounding_box() == before
        expect(frame.locator('body')).to_have_attribute('data-preview-test', 'active')
        if not lite:
            find('#legend-button').click()
            expect(find('#type-legend')).to_be_visible()
            page.keyboard.press('Escape')
            expect(find('#type-legend')).to_be_hidden()
            find('[data-tool=move]').hover()
            expect(find('#control-hint')).to_contain_text('W')
            snap('tool')
            find('[data-tool=move]').focus()
            page.keyboard.press('Tab')
            expect(find('#control-hint')).to_contain_text('旋转')
            page.mouse.move(1, 1)
        for width in WIDTHS:
            measure('editor', width)
            if width in (390, 1120):
                snap('editor-' + str(width))
        find('#aspect-ratio').select_option('custom')
        for width in (320, 390, 861, 1024, 1440):
            measure('custom', width)
        find('#aspect-ratio').select_option('portrait')
        preview = find('#game-frame').bounding_box()
        find('#brush-button').click()
        expect(find('#brush-shape')).to_be_visible()
        find('#brush-shape').select_option('rect')
        assert find('#game-frame').bounding_box() == preview, 'Brush controls shifted the canvas'
        for width in (320, 390, 861, 1024, 1440):
            measure('brush', width)
        snap('brush')
        find('#close-note' if lite else '#brush-button').click()
        for pane in (['params', 'assets', 'packages', 'codex'] if lite else
                     ['materials', 'params', 'assets', 'packages', 'codex', 'review']):
            find('[data-work=' + pane + ']').click()
            expect(find('#' + pane + '-pane')).to_be_visible()
            for width in (320, 390, 861, 1120, 1440):
                measure(pane, width)
            page.mouse.move(1, 1)
            snap('pane-' + pane)
        find('#theme-button').click()
        find('#theme-grid [data-theme=paper]').click()
        expect(find('html')).to_have_attribute('data-theme', 'paper')
        page.wait_for_timeout(180)
        snap('paper')
        expect(frame.locator('body')).to_have_attribute('data-preview-test', 'active')
        assert not errors, errors
        return metrics
    finally:
        if out:
            (out / (html.stem + '.json')).write_text(json.dumps(
                dict(metrics=metrics, errors=errors), ensure_ascii=False, indent=2), encoding='utf8')
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(channel='chrome')
        try:
            for path in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
                results = check(chrome, path, args.out)
                print(path.name, sum(map(len, results.values())), 'layouts passed')
        finally:
            chrome.close()

"""Check panel resizing and the live iframe in the bundled offline workbench."""
import argparse
import hashlib
import json
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH


def dimensions(page):
    return page.evaluate("""() => Object.fromEntries(
      ['hierarchy-panel','stage-panel','inspector-panel','journal-panel','stage-well','game-frame']
      .map(id => {
        const rect = document.getElementById(id)?.getBoundingClientRect();
        return [id, rect ? [rect.width, rect.height] : null];
      }))""")


def drag(page, divider, dx=0, dy=0):
    divider.evaluate("el => el.scrollIntoView({block:'center'})")
    box = divider.bounding_box()
    x, y = box['x'] + box['width']/2, box['y'] + box['height']/2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x+dx, y+dy, steps=6)
    page.mouse.up()
    assert page.locator('body[data-resizing]').count() == 0


def run(html):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        context = browser.new_context(offline=True, viewport={'width':1440,'height':900})
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        try:
            page.goto(html.as_uri())
            first, second, journal = page.locator('[role=separator]').all()
            expect(first).to_have_attribute('aria-orientation','vertical')
            playable = {'name':'panel-check.html', 'mimeType':'text/html',
                        'buffer':b'<!doctype html><title>Layout</title><button id="object">Object</button>'}
            page.locator('#file-input').set_input_files(playable)
            expect(page.locator('#pause-button')).to_be_enabled()
            page.locator('#aspect-ratio').select_option('fit')
            original = dimensions(page)
            drag(page, first, dx=151)
            drag(page, second, dx=-57)
            drag(page, journal, dy=-74)
            enlarged = dimensions(page)
            for panel,axis,delta in [('hierarchy-panel',0,151),('inspector-panel',0,57),('journal-panel',1,74)]:
                assert enlarged[panel][axis] - original[panel][axis] == delta, enlarged
            assert enlarged['stage-panel'][0] == original['stage-panel'][0] - 208
            page.wait_for_function("""() => {
              const f=document.getElementById('game-frame'), well=document.getElementById('stage-well');
              return f.clientWidth===well.clientWidth && f.clientHeight===well.clientHeight;
            }""")
            expect(page.frame_locator('#game-frame').locator('#object')).to_be_visible()
            page.reload()
            page.locator('[data-pj=empty]').click()
            assert dimensions(page)['hierarchy-panel'] == enlarged['hierarchy-panel']
            assert dimensions(page)['inspector-panel'] == enlarged['inspector-panel']
            assert dimensions(page)['journal-panel'] == enlarged['journal-panel']
            first.press('ArrowLeft')
            assert dimensions(page)['hierarchy-panel'][0] == enlarged['hierarchy-panel'][0] - 8
            first.press('End')
            assert dimensions(page)['stage-panel'][0] >= 295
            first.dblclick()
            assert dimensions(page)['hierarchy-panel'][0] == original['hierarchy-panel'][0]
            second.press('Home')
            assert dimensions(page)['inspector-panel'][0] == 220
            second.press('Enter')
            assert dimensions(page)['inspector-panel'][0] == original['inspector-panel'][0]
            journal.press('End')
            assert dimensions(page)['stage-panel'][1] >= 315
            journal.press('Enter')

            page.set_viewport_size({'width':390,'height':844})
            expect(first).to_have_attribute('aria-orientation','horizontal')
            page.locator('#file-input').set_input_files(playable)
            expect(page.locator('#pause-button')).to_be_enabled()
            page.locator('#aspect-ratio').select_option('fit')
            mobile = dimensions(page)
            drag(page, first, dy=-55)
            drag(page, second, dy=45)
            drag(page, journal, dy=-65)
            adjusted = dimensions(page)
            assert adjusted['stage-panel'][1] == mobile['stage-panel'][1] - 55
            assert adjusted['hierarchy-panel'][1] == mobile['hierarchy-panel'][1] + 45
            assert adjusted['inspector-panel'][1] == mobile['inspector-panel'][1] - 65
            assert adjusted['journal-panel'][1] == mobile['journal-panel'][1] + 65
            assert adjusted['game-frame'] == adjusted['stage-well']
            page.reload()
            page.locator('[data-pj=empty]').click()
            restored = dimensions(page)
            assert all(restored[k] == v for k,v in adjusted.items() if k.endswith('-panel'))
            page.locator('[data-work=assets]').click()
            expect(second).to_be_hidden()
            expect(first).to_be_visible()
            for width in [320,620,820,861,1024,1440]:
                page.set_viewport_size({'width':width,'height':780})
                page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
            page.wait_for_function("w => document.getElementById('hierarchy-panel').getBoundingClientRect().width === w",
                                   arg=original['hierarchy-panel'][0])
            assert not errors, errors
            return {'browser':browser.version,'sha256':hashlib.sha256(html.read_bytes()).hexdigest(),
                    'desktopBefore':original,'desktopAfter':enlarged,'mobileBefore':mobile,'mobileAfter':adjusted,
                    'keyboardLimits':True,'resetAndPersistence':True,'fitIframe':True,
                    'noHorizontalOverflowWidths':[320,620,820,861,1024,1440],'pageErrors':errors}
        finally:
            browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--html',type=Path,default=WORKBENCH)
    parser.add_argument('--report',type=Path)
    args = parser.parse_args()
    result = json.dumps(run(args.html.resolve()),ensure_ascii=False,indent=2)
    if args.report:
        args.report.parent.mkdir(parents=True,exist_ok=True)
        args.report.write_text(result,encoding='utf8')
    print(result)

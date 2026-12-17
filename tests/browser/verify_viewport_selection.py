"""Keep a directly picked Cocos selection through pane resizing and a change of aspect."""
import argparse
import hashlib
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame, native_drop


def check(page, game, out):
    native_drop(page.context.new_cdp_session(page), page.locator('#stage-empty'), [game])
    expect(page.locator('#adapter-label')).to_have_text('cocos', timeout=60000)
    frame = live_frame(page)
    frame.wait_for_function("cc.director.getScene().getComponentInChildren('RepairTripFlow')?.ready", timeout=60000)
    page.locator('#pause-button').click()
    overlay = page.locator('#world-overlay')
    expect(overlay).to_be_visible()
    page.locator('#aspect-ratio').select_option('portrait')
    # Sample actual pickable surfaces, preferring smaller scene props over backdrop meshes.
    points = frame.evaluate("""() => {
        const hits = new Map();
        for (const v of [.5,.6,.4,.67,.34,.74,.8]) for (const u of [.5,.38,.62,.29,.71,.19,.81]) {
            const id = reviewCocos.pick(innerWidth*u,innerHeight*v);
            if (!id || hits.has(id)) continue;
            const {bounds:b,name,path} = reviewCocos.inspect(id);
            if (b && b.w>7 && b.h>7 && b.w<innerWidth*.9 && b.h<innerHeight*.8) hits.set(id,{id,u,v,name,path});
        }
        return [...hits.values()];
    }""")
    assert len(points) >= 2, points
    game_box = overlay.bounding_box()
    second = next((p for p in points if p['name'] == 'SharedCoachwork'), points[0])
    first = next(p for p in points if abs(p['u'] - second['u']) + abs(p['v'] - second['v']) > .18)
    page.locator('button[data-tool=hand]').click()
    preview = page.locator('#viewport-preview > .pick-preview')
    for point, modifiers in [(first, []), (second, ['Control'])]:
        position = {'x': game_box['width'] * point['u'], 'y': game_box['height'] * point['v']}
        overlay.hover(position=position)
        expect(preview).to_have_attribute('data-node-id', point['id'])
        expect(preview.locator('.pick-preview-label')).to_have_text(point['name'])
        expect(page.locator('.tree-item[aria-pressed=true]')).to_have_count(int(bool(modifiers)))
        predicted = preview.locator('.pick-preview-box').bounding_box()
        if out:
            page.locator('#stage-panel').screenshot(path=out / ('hover-add.png' if modifiers else 'hover.png'))
        overlay.click(position=position, modifiers=modifiers)
        expect(preview).to_be_hidden()
        expect(page.locator('#object-path')).to_contain_text(point['path'])
        confirmed = page.locator('#selection-box').bounding_box()
        assert all(abs(predicted[k] - confirmed[k]) < 2 for k in predicted), (predicted, confirmed)
    expect(page.locator('#object-name')).to_have_text('已选 2 个对象')
    expect(page.locator('#object-path')).to_contain_text(second['path'])
    expect(page.locator('#selection-box')).to_be_visible()
    expect(page.locator('.selection-peer')).to_have_count(1)
    # Moving just a sidebar in portrait often keeps the fitted drawing buffer exactly the same size.
    divider = page.locator('[data-split=first]')
    before = int(divider.get_attribute('aria-valuenow'))
    divider.focus()
    divider.press('Shift+ArrowLeft')
    assert int(divider.get_attribute('aria-valuenow')) < before
    expect(page.locator('#selection-box')).to_be_visible()
    expect(page.locator('.selection-peer')).to_be_visible()
    page.locator('#aspect-ratio').select_option('fit')
    page.wait_for_function("""() => {
        const box = document.querySelector('#frame-wrap').getBoundingClientRect();
        return box.width > box.height && !document.querySelector('#selection-box').hidden &&
               document.querySelectorAll('.selection-peer').length === 1;
    }""")
    for point, selector in [(first,'.selection-peer'), (second,'#selection-box')]:
        bounds = frame.evaluate('id => reviewCocos.inspect(id).bounds', point['id'])
        actual = page.locator(selector).evaluate("el => ['left','top','width','height'].map(k=>parseFloat(el.style[k]))")
        assert all(abs(a - bounds[k]) < 2 for a,k in zip(actual,['x','y','w','h'])), (actual,bounds)
    page.locator('#world-focus').click()
    for _ in range(3):
        page.locator('#world-nearer').click()
    expect(page.locator('#object-name')).to_have_text('已选 2 个对象')
    expect(page.locator('.selection-peer')).to_be_visible()
    if out:
        page.screenshot(path=out / '工作台多选与分区.png')
    page.locator('#pause-button').click()
    expect(overlay).to_be_hidden()
    expect(page.locator('#selection-box')).to_be_hidden()
    expect(page.locator('.selection-peer')).to_have_count(0)
    return {'playable':game.name, 'selected':[first['path'], second['path']], 'hoverMatchesSelection':True,
            'sidebarResizeKeptSelection':True, 'refittedBothOutlines':True, 'resumeRestoredGame':True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument('--game', type=Path, required=True, help='Local self-contained RV repair level HTML with RepairTripFlow')
    parser.add_argument('--out', type=Path, help='Optional folder for verification JSON and screenshot')
    args = parser.parse_args()
    if not args.game.is_file():
        parser.error(f"Fixture does not exist: {args.game}")
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        page = browser.new_page(offline=True, viewport={'width':1440, 'height':900})
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.goto(args.html.resolve().as_uri(), wait_until='domcontentloaded')
        result = check(page,args.game.resolve(),args.out)
        assert not errors, errors
        result.update(offline=True, browser=browser.version, pageErrors=errors,
                      sha256=hashlib.sha256(args.html.read_bytes()).hexdigest())
        if args.out:
            (args.out / 'viewport-selection.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
        print(json.dumps(result, ensure_ascii=False))
        browser.close()

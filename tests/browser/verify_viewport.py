"""Verify exact game resolution, scaled picking, and canvas resizing in offline Chrome."""
import argparse
import hashlib
import json
import re
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, live_frame


GAME = b"""<!doctype html><meta name=viewport content="width=device-width,initial-scale=1">
<style>html,body{margin:0;width:100%;height:100%}button{position:absolute;
left:28%;top:37%;width:12%;height:16%}</style><button id=target>Target</button>
<script>document.onclick=e=>document.body.dataset.hit=[e.clientX,e.clientY]</script>"""


def check_camera(page, game):
    page.set_viewport_size({'width':1440,'height':900})
    page.locator('#file-input').set_input_files(game)
    expect(page.locator('#adapter-label')).to_have_text('cocos',timeout=60000)
    frame = live_frame(page)
    frame.wait_for_function("cc.director.getScene().getComponentInChildren('RepairTripFlow')?.ready",timeout=60000)
    page.locator('#aspect-ratio').select_option('custom')
    for field,size in [('width',1080),('height',1440)]:
        control = page.locator('#viewport-'+field)
        control.fill(str(size))
        control.press('Enter')
    frame.wait_for_function('innerWidth===1080 && innerHeight===1440',polling=50)
    page.locator('#pause-button').click()
    overlay = page.locator('#world-overlay')
    expect(overlay).to_be_visible()
    page.locator('button[data-tool=hand]').click()
    point = frame.evaluate("""() => {
      for (const v of [.45,.54,.64,.72]) for (const u of [.32,.43,.52,.61,.7]) {
        const id=reviewCocos.pick(u*innerWidth,v*innerHeight);
        if (!id) continue;
        const {path,bounds:b}=reviewCocos.inspect(id);
        if (b && b.w>10 && b.w<800 && b.h<1000) return {u,v,path};
      }
    }""")
    assert point
    rect = overlay.bounding_box()
    x,y = rect['x']+rect['width']*point['u'],rect['y']+rect['height']*point['v']
    page.mouse.click(x,y)
    expect(page.locator('#object-path')).to_contain_text(point['path'])
    expect(page.locator('#selection-box')).to_be_visible()
    observer = "cc.director.getScene().getComponentsInChildren('cc.Camera').find(c=>c.node.name==='审阅台编辑器相机')"
    position = observer + '.node.worldPosition.toString()'
    previous = frame.evaluate(position)
    page.mouse.move(x,y)
    page.mouse.down()
    page.mouse.move(x+54,y+21,steps=6)
    page.mouse.up()
    frame.wait_for_function('p=>'+position+'!==p',arg=previous,polling=50)
    pixels = overlay.evaluate('el=>[el.width,el.height]')
    assert pixels == [int(rect['width']+.5),int(rect['height']+.5)], (pixels,rect)
    return {'game':game.name,'logical':[1080,1440],'preview':[rect['width'],rect['height']],
            'guideBitmap':pixels,'picked':point['path'],'orbit':True}


def check(html, game=None):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome',args=['--enable-unsafe-swiftshader'])
        ctx = browser.new_context(offline=True, has_touch=True, viewport={'width':1440,'height':900})
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(html.as_uri())
        page.locator('#file-input').set_input_files({'name':'sizing.html','mimeType':'text/html','buffer':GAME})
        expect(page.locator('#pause-button')).to_be_enabled()
        mode = page.locator('#aspect-ratio')
        frame = live_frame(page)

        def logical():
            return frame.evaluate('[innerWidth,innerHeight]')

        def expect_size(expected):
            # Picking pauses the game clock. Keep polling in the host process,
            # since a timer inside the sandbox may not fire until play resumes.
            deadline = time.monotonic() + 5
            actual = logical()
            while actual != expected and time.monotonic() < deadline:
                time.sleep(.05)
                actual = logical()
            assert actual == expected, (expected, actual)

        def set_size(w,h):
            mode.select_option('custom')
            for selector,value in [('#viewport-width',w),('#viewport-height',h)]:
                field = page.locator(selector)
                field.fill(str(value))
                field.press('Enter')
            expect_size([w,h])
            page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')

        def visual():
            return page.locator('#game-frame').bounding_box()

        def drag(edge,dx,dy,touch=False):
            handle = page.locator(f'.viewport-handle[data-edge={edge}]')
            rect = handle.bounding_box()
            well = page.locator('#stage-well').bounding_box()
            x = max(well['x']+1,min(rect['x']+rect['width']/2,well['x']+well['width']-1))
            y = max(well['y']+1,min(rect['y']+rect['height']/2,well['y']+well['height']-1))
            if touch:
                cdp = ctx.new_cdp_session(page)
                try:
                    for event,points in [('touchStart',[{'x':x,'y':y}]),('touchMove',[{'x':x+dx,'y':y+dy}]),('touchEnd',[])]:
                        cdp.send('Input.dispatchTouchEvent', {'type':event,'touchPoints':points})
                finally:
                    cdp.detach()
            else:
                page.mouse.move(x,y)
                page.mouse.down()
                page.mouse.move(x+dx,y+dy,steps=5)
                page.mouse.up()
            assert not page.locator('body[data-canvas-resize]').count()

        preset = logical()
        assert abs(preset[0]/preset[1] - 9/16) < .01
        mode.select_option('landscape')
        frame.wait_for_function('Math.abs(innerWidth/innerHeight-16/9)<.01')
        mode.select_option('fit')
        well = page.locator('#stage-well').bounding_box()
        expect_size([well['width'],well['height']])
        mode.select_option('portrait')
        expect_size(preset)
        drag('e',20,0)
        expect(mode).to_have_value('custom')
        expect_size([preset[0]+40,preset[1]])
        for edge,dx,dy,dw,dh in [
            ('w',-11,0,22,0),('e',9,0,18,0),('n',0,-7,0,14),('s',0,12,0,24),
            ('ne',6,-4,12,8),('nw',-8,-6,16,12),('se',10,8,20,16),('sw',-3,5,6,10)
        ]:
            set_size(250,200)
            drag(edge,dx,dy,touch=edge=='sw')
            expect_size([250+dw,200+dh])
        set_size(1920,1080)
        # Check the post-resize hit map without generating a pointer event.
        hit = [.34,.45]
        frame.wait_for_function(
            "([u,v])=>document.elementFromPoint(innerWidth*u,innerHeight*v)?.id==='target'", arg=hit)
        screen = visual()
        large_scale = screen['width']/1920
        assert 0 < large_scale < 1 and abs(screen['height'] - 1080*large_scale) < .1
        native = page.locator('#viewport-native')
        native.click()
        expect(native).to_have_attribute('aria-pressed', 'true')
        assert visual()['width'] == 1920 and visual()['height'] == 1080
        stage = page.locator('#stage-well')
        stage.evaluate('w=>w.scrollTo(460,246)')
        # Wait for Chrome to present the iframe's new hit-test regions.
        page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')
        assert stage.evaluate('w=>w.scrollLeft===460 && w.scrollTop===246')
        original = visual()
        page.mouse.click(original['x']+653,original['y']+486)
        expect(frame.locator('body')).to_have_attribute('data-hit', '653,486')
        frame.locator('body').evaluate('el=>delete el.dataset.hit')
        native.click()
        page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')
        assert logical() == [1920,1080] and abs(visual()['width'] - screen['width']) < .1
        assert stage.evaluate('w=>!w.scrollLeft && !w.scrollTop')
        page.mouse.click(screen['x']+screen['width']*hit[0],screen['y']+screen['height']*hit[1])
        expect(frame.locator('body')).to_have_attribute('data-hit',re.compile(r'\d+,\d+'))
        coords = [int(n) for n in frame.locator('body').get_attribute('data-hit').split(',')]
        assert abs(coords[0]-1920*hit[0]) < 4 and abs(coords[1]-1080*hit[1]) < 4, coords
        page.locator('#pick-button').click()
        page.mouse.move(screen['x']+screen['width']*hit[0],screen['y']+screen['height']*hit[1])
        preview = page.locator('#viewport-preview > .pick-preview')
        expect(preview.locator('.pick-preview-label')).to_have_text('button#target')
        predicted = preview.locator('.pick-preview-box').bounding_box()
        page.mouse.click(screen['x']+screen['width']*hit[0],screen['y']+screen['height']*hit[1])
        expect(page.locator('#object-path')).to_contain_text('#target')
        box = page.locator('#selection-box')
        expect(box).to_be_visible()
        confirmed = box.bounding_box()
        assert all(abs(confirmed[k]-predicted[k])<2 for k in confirmed), (confirmed,predicted)
        for w,h in [(1920,1080),(1333,911)]:
            set_size(w,h)
            target = frame.locator('#target').evaluate('e=>e.getBoundingClientRect().toJSON()')
            screen = visual()
            scale = screen['width']/w
            expected = dict(x=screen['x']+target['x']*scale, y=screen['y']+target['y']*scale,
                            width=target['width']*scale, height=target['height']*scale)
            page.wait_for_function("""b => {
                const r=document.getElementById('selection-box').getBoundingClientRect();
                return Object.entries(b).every(([k,v])=>Math.abs(r[k]-v)<2);
            }""",arg=expected,timeout=5000)
        # Resizing just the enclosing panel preserves the logical resolution and the overlay.
        page.locator('[data-split=first]').press('Shift+ArrowRight')
        assert logical() == [1333,911]
        expect(box).to_be_visible()
        page.locator('#viewport-width').fill('-3')
        page.locator('#viewport-width').press('Enter')
        assert logical() == [1333,911]
        set_size(250,200)
        drag('se',1800,1100)
        screen = visual()
        well = page.locator('#stage-well').bounding_box()
        for axis,extent in [('x','width'),('y','height')]:
            assert screen[axis] >= well[axis]-1 and screen[axis]+screen[extent] <= well[axis]+well[extent]+1
        set_size(390,844)
        mode.select_option('landscape')
        mode.select_option('custom')
        expect_size([390,844])
        page.set_viewport_size({'width':390,'height':844})
        assert logical() == [390,844]
        assert page.evaluate('document.documentElement.scrollWidth===innerWidth')
        assert not errors, errors
        result = {'browser':browser.version,'sha256':hashlib.sha256(html.read_bytes()).hexdigest(),
                  'presets':True,'customGameResolution':[1920,1080],'largePreviewScale':large_scale,
                  'scaledGameClick':coords,'nativeSizeScrolledClick':True,'selectedOverlayAfterResize':True,'mouseAndTouchHandles':8,
                  'panelBounds':True,'mobile':True,'invalidInputPreservesResolution':True,'pageErrors':errors}
        if game:
            result['cocos'] = check_camera(page,game)
            assert not errors, errors
        browser.close()
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--html',type=Path,default=WORKBENCH)
    parser.add_argument('--game',type=Path,help='Optional self-contained Cocos RV repair level')
    parser.add_argument('--report',type=Path)
    args = parser.parse_args()
    result = json.dumps(check(args.html.resolve(),args.game),indent=2,ensure_ascii=False)
    if args.report:
        args.report.parent.mkdir(parents=True,exist_ok=True)
        args.report.write_text(result,encoding='utf8')
    print(result)

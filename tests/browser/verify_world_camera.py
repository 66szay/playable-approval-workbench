"""Exercise the two Cocos views and relative transform sliders in the offline workbench."""
import base64
import hashlib
import io
import json
import time
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, drag_axis, live_frame, read_export


def difference(first, second):
    def rgb(data):
        return Image.open(io.BytesIO(data)).convert('RGB').resize((80, 100))
    return sum(ImageStat.Stat(ImageChops.difference(rgb(first), rgb(second))).mean) / 3


def preview(page):
    return base64.b64decode(page.locator('#main-image').get_attribute('src').split(',')[1])


def drag(page, locator, dx, dy):
    box = locator.bounding_box()
    x, y = box['x'] + box['width'] * .55, box['y'] + box['height'] * .6
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx, y + dy, steps=6)
    page.mouse.up()


def hold_number(page, field, dx):
    field.scroll_into_view_if_needed()
    rect = field.bounding_box()
    x = round(rect['x'] + rect['width']/2)
    y = round(rect['y'] + rect['height']/2)
    page.mouse.move(x,y)
    page.mouse.down()
    page.mouse.move(x+dx,y,steps=6)


def verify_camera_number_drag(page, frame, main, start):
    field=page.locator('#transform-position-x')
    apply=page.locator('#apply-transform')
    undo=page.locator('#undo-transform')
    page.locator('#transform-step').fill('0.25')
    def check_x(expected):
        page.wait_for_function("x=>Math.abs(document.querySelector('#transform-position-x').valueAsNumber-x)<1e-7",arg=expected)
        actual=frame.evaluate("id=>reviewCocos.inspect(id).position[0]",main)
        assert abs(actual-expected)<1e-7, (actual,expected)
    # Move beyond the input and the ten increments available on the range control.
    hold_number(page,field,-128)
    check_x(start-4)
    page.mouse.up()
    expect(apply).to_be_enabled()
    undo.click()
    expect(apply).to_be_enabled()
    check_x(start)
    hold_number(page,field,24)
    check_x(start+.75)
    page.keyboard.press('Escape')
    page.mouse.up()
    expect(apply).to_be_enabled()
    check_x(start)
    records=read_export(page)['sessions'][0]['records']
    drags=[r for r in records if r.get('input')=='number-drag']
    assert len(drags)==1 and drags[0]['step']==.25
    assert any(r.get('undoOf')==drags[0]['id'] for r in records)
    page.locator('#transform-step').fill('1')
    return {'start':start,'afterDrag':drags[0]['after']['position'][0],'step':.25,'undoAndEscape':True}


def verify_number_draft(page):
    x=page.locator('#transform-position-x')
    y=page.locator('#transform-position-y')
    apply=page.locator('#apply-transform')
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    x.click()
    expect(x).to_be_focused()
    x.press('Control+a')
    x.press_sequentially('12.5')
    expect(x).to_have_value('12.5')
    expect(page.locator('#pause-label')).to_have_text('暂停')
    hold_number(page,y,24)
    page.mouse.up()
    expect(y).to_have_value('3')
    hold_number(page,y,-16)
    expect(y).to_have_value('1')
    page.keyboard.press('Escape')
    page.mouse.up()
    expect(y).to_have_value('3')
    expect(x).to_have_value('12.5')
    apply.click()
    expect(apply).to_be_enabled()
    last=read_export(page)['sessions'][0]['records'][-1]
    assert last['kind']=='transform' and last['after']['position']==[12.5,3,0],last
    # Start a fresh scrub directly on a running game's numeric field.
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    hold_number(page,x,16)
    page.mouse.up()
    expect(page.locator('#pause-label')).to_have_text('继续')
    expect(x).to_have_value('14.5')
    expect(apply).to_be_enabled()
    return {'typedX':12.5,'draggedDraftY':3,'runningGameDragX':14.5}


def verify_touch_number(page):
    field=page.locator('#transform-position-y')
    field.scroll_into_view_if_needed()
    rect=field.bounding_box()
    x,y=round(rect['x']+rect['width']/2),round(rect['y']+rect['height']/2)
    original=float(field.input_value())
    cdp=page.context.new_cdp_session(page)
    try:
        cdp.send('Emulation.setTouchEmulationEnabled',{'enabled':True,'maxTouchPoints':1})
        for release,start in [('touchEnd',original),('touchCancel',original+4)]:
            for event,dx in [('touchStart',0),('touchMove',16),('touchMove',32)]:
                cdp.send('Input.dispatchTouchEvent',{'type':event,'touchPoints':[{'x':x+dx,'y':y}]})
            expect(field).to_have_value(str(int(start+4)))
            cdp.send('Input.dispatchTouchEvent',{'type':release,'touchPoints':[]})
            expect(page.locator('#apply-transform')).to_be_enabled()
            expect(field).to_have_value(str(int(original+4)))
        records=read_export(page)['sessions'][0]['records']
        assert len([r for r in records if r.get('input')=='number-drag' and r['axis']=='y'])==1
        return {'start':original,'committed':original+4,'cancelRestored':True}
    finally:
        cdp.send('Emulation.setTouchEmulationEnabled',{'enabled':False})
        cdp.detach()


def verify(page, game, out):
    page.set_default_timeout(15000)
    page.locator('#file-input').set_input_files(game)
    page.wait_for_function("document.querySelector('#adapter-label').textContent==='cocos'", timeout=75000)
    page.locator('#aspect-ratio').select_option('portrait')
    frame = live_frame(page)
    scene = "cc.director.getScene()"
    cams = scene + ".getComponentsInChildren('cc.Camera')"
    frame.wait_for_function(scene + ".getComponentInChildren('RepairTripFlow')?.ready")
    count = frame.evaluate(cams + ".length")
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    overlay = page.locator('#world-overlay')
    expect(page.locator('#pick-button')).to_have_attribute('aria-pressed','true')
    expect(overlay).to_be_visible()
    assert frame.evaluate(cams + ".length") == count + 1
    main = frame.evaluate(cams + ".find(c=>c.node.name==='Overhead Camera').node.uuid")
    initial = frame.evaluate("id=>reviewCocos.inspect(id)", main)
    page.locator('#world-toggle').click()
    expect(overlay).to_be_hidden()
    shot = page.locator('#game-frame').screenshot()
    frozen = page.locator('#frame-value').inner_text()
    page.locator('#world-toggle').click()
    page.wait_for_function("document.querySelector('#main-image').naturalHeight>0")
    expect(overlay).to_be_visible()
    original = preview(page)
    comparison = difference(shot, original)
    assert comparison < 8, ('小窗与原游戏帧不匹配', comparison)
    observer = cams + ".find(c=>c.node.name==='审阅台编辑器相机').node"
    coords = observer + ".worldPosition.toString()"

    def wait_for_camera(previous):
        # The editor sends navigation on the host's next frame. Both RAF and
        # timers inside the paused game are frozen, so poll from the test.
        deadline = time.monotonic() + 15
        while frame.evaluate(coords) == previous:
            if time.monotonic() > deadline:
                raise AssertionError(f'Editor camera stayed at {previous}')
            time.sleep(.05)

    eye = frame.evaluate(coords)
    drag(page, overlay, 54, 23)
    wait_for_camera(eye)
    page.locator('[data-nav=pan]').click()
    eye = frame.evaluate(coords)
    drag(page, overlay, -35, 10)
    wait_for_camera(eye)
    eye = frame.evaluate(coords)
    overlay.hover()
    page.mouse.wheel(0, -110)
    wait_for_camera(eye)
    assert preview(page) == original
    world_image = page.locator('#game-frame').screenshot()
    visual_delta = difference(world_image, original)
    assert visual_delta > 9, visual_delta
    assert frame.evaluate("id=>reviewCocos.inspect(id).position", main) == initial['position']
    assert frame.evaluate("id=>reviewCocos.inspect(id).rotation", main) == initial['rotation']
    assert page.locator('#frame-value').inner_text() == frozen
    assert not frame.evaluate("reviewCocos.nodes().some(n=>n.name==='审阅台编辑器相机')")
    before_reset=frame.evaluate(coords)
    page.locator('#world-reset').click()
    # Find points using the drawn meshes and observer projection, independently of the picking code.
    wait_for_camera(before_reset)
    targets = frame.evaluate("""() => {
      const scene=cc.director.getScene(), canvas=cc.game.canvas, r=canvas.getBoundingClientRect();
      const cam=scene.getComponentsInChildren('cc.Camera').find(c=>c.node.name==='审阅台编辑器相机');
      let rotated=false;
      for(let el=canvas;el;el=el.parentElement) if(el.style.transform.includes('rotate(90deg)')) rotated=true;
      const names = scene.name === 'DesertRVRepairDay'
        ? ['Replacement wheel', 'SharedCoachwork']
        : ['Young trail pine', 'Meadow sapling'];
      return names.map(name=>{
        const m=scene.renderScene.models.find(m=>m.node?.name===name && m.enabled);
        const p=cam.worldToScreen(m.worldBounds.center), u=p.x/cam.camera.width, v=p.y/cam.camera.height;
        return {name,x:(r.x+r.width*(rotated?v:u))/innerWidth,y:(r.y+r.height*(rotated?u:1-v))/innerHeight};
      });
    }""")
    target,second=targets
    expect(page.locator('#pick-button')).to_have_attribute('aria-pressed','true')
    expect(page.locator('#clear-selection')).to_be_disabled()
    box = page.locator('#game-frame').bounding_box()
    x,y = box['x'] + box['width']*target['x'], box['y'] + box['height']*target['y']
    eye = frame.evaluate(coords)
    page.mouse.move(x-1,y-1)
    hover = page.locator('#viewport-preview > .pick-preview')
    expect(hover.locator('.pick-preview-label')).to_have_text(target['name'])
    expect(hover.locator('.pick-preview-box')).to_be_visible()
    expect(page.locator('#clear-selection')).to_be_disabled()
    page.mouse.down()
    page.mouse.move(x,y)
    page.mouse.up()
    expect(page.locator('#object-name')).to_have_text(target['name'])
    assert frame.evaluate(coords) == eye
    page.keyboard.down('Control')
    try:
        other_x,other_y=box['x']+box['width']*second['x'],box['y']+box['height']*second['y']
        page.mouse.move(other_x,other_y)
        expect(hover.locator('.pick-preview-label')).to_have_text(second['name'])
        expect(hover.locator('.pick-preview-box')).to_be_visible()
        expect(page.locator('#object-name')).to_have_text(target['name'])
        page.mouse.click(other_x,other_y)
        expect(page.locator('#object-name')).to_have_text('已选 2 个对象')
        page.mouse.click(x,y)
        expect(page.locator('#object-name')).to_have_text(second['name'])
    finally:
        page.keyboard.up('Control')
    drag(page,overlay,-20,-12)
    wait_for_camera(eye)
    expect(page.locator('#object-name')).to_have_text(second['name'])
    page.locator('#edit-main-camera').click()
    expect(page.locator('#object-name')).to_have_text(initial['name'])
    page.locator('#world-focus').click()
    origin=frame.evaluate("id=>reviewCocos.inspect(id).gizmo.origin",main)
    assert abs(origin[0]-box['width']/2)<3 and abs(origin[1]-box['height']/2)<3, origin
    page.locator('#world-reset').click()
    page.locator('button[data-tool=move]').click()
    expect(page.locator('button[data-tool=move]')).to_have_attribute('aria-pressed','true')
    drag_axis(page,'move','x',19,0)
    expect(page.locator('#undo-transform')).to_be_enabled()
    assert abs(frame.evaluate("id=>reviewCocos.inspect(id).position[0]",main)-initial['position'][0])>.05
    page.locator('#undo-transform').click()
    expect(page.locator('#apply-transform')).to_be_enabled()
    edit_eye = frame.evaluate(coords)
    number_drag=verify_camera_number_drag(page,frame,main,initial['position'][0])
    value = page.locator('#transform-position-x')
    slider = page.get_by_role('slider', name='滑动调节位置 X', exact=True)
    expect(page.locator('#transform-step')).to_have_value('1')
    slider.focus()
    slider.press('ArrowRight')
    expect(page.locator('#undo-transform')).to_be_enabled()
    assert abs(float(value.input_value()) - initial['position'][0] - 1) < 1e-6
    changed = difference(original, preview(page))
    assert changed > 1 and frame.evaluate(coords) == edit_eye, changed
    page.locator('#undo-transform').click()
    frame.wait_for_function("([id,x])=>Math.abs(reviewCocos.inspect(id).position[0]-x)<1e-6", arg=[main,initial['position'][0]])
    expect(page.locator('#undo-transform')).to_be_disabled()
    assert difference(original, preview(page)) < 1
    page.locator('#transform-step').fill('0.25')
    rotation = page.locator('input[type=range][data-field=rotation][data-axis=y]')
    rotation.press('ArrowLeft')
    expect(page.locator('#undo-transform')).to_be_enabled()
    assert abs(float(page.locator('#transform-rotation-y').input_value()) - initial['rotation'][1] + .25) < 1e-4
    page.locator('#undo-transform').click()
    expect(page.locator('#undo-transform')).to_be_disabled()
    # Cancel a drag after the live transform reached the engine.
    expect(slider).to_be_enabled()
    slider.scroll_into_view_if_needed()
    rect = slider.bounding_box()
    x, y = rect['x'] + rect['width']/2, rect['y'] + rect['height']/2
    page.mouse.move(x,y)
    page.mouse.down()
    page.mouse.move(x + rect['width']*.42, y, steps=5)
    frame.wait_for_function("([id,x])=>Math.abs(reviewCocos.inspect(id).position[0]-x)>.1", arg=[main,initial['position'][0]])
    page.keyboard.press('Escape')
    page.mouse.up()
    frame.wait_for_function("([id,x])=>Math.abs(reviewCocos.inspect(id).position[0]-x)<1e-6", arg=[main,initial['position'][0]])
    expect(page.locator('#undo-transform')).to_be_disabled()
    lens = page.locator('#lens-value')
    height = float(lens.input_value())
    lens.fill(str(height*1.5))
    page.locator('#camera-lens button').click()
    expect(page.locator('#undo-transform')).to_be_enabled()
    assert difference(original, preview(page)) > 2
    if out:
        page.screenshot(path=out/'编辑器相机与主视角.png')
    page.locator('#undo-transform').click()
    expect(page.locator('#undo-transform')).to_be_disabled()
    expect(slider).to_be_enabled()
    assert abs(float(lens.input_value())-height)<1e-6
    page.locator('#aspect-ratio').select_option('landscape')
    page.wait_for_function("document.querySelector('#main-image').naturalWidth>document.querySelector('#main-image').naturalHeight")
    page.locator('#world-toggle').click()
    expect(overlay).to_be_hidden()
    assert frame.evaluate(cams + ".length") == count
    page.locator('#world-toggle').click()
    expect(overlay).to_be_visible()
    page.locator('#pause-button').click()
    expect(overlay).to_be_hidden()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    frame.wait_for_function("!cc.director.isPaused() && " + cams + ".every(c=>c.camera.enabled)")
    assert frame.evaluate(cams + ".length") == count
    records = read_export(page)['sessions'][0]['records']
    assert [r['step'] for r in records if r.get('input')=='slider'] == [1, .25]
    assert len([r for r in records if r['kind']=='lens'])==1
    # Exercise the alternate projection on a paused runtime fixture, then replace the session.
    page.locator('#world-toggle').click()
    expect(overlay).to_be_visible()
    expect(page.locator('#pause-label')).to_have_text('继续')
    frame.evaluate("id=>{const c=cc.director.getScene().getComponentsInChildren('cc.Camera').find(c=>c.node.uuid===id);c.projection=1;reviewCocos.redraw()}",main)
    page.locator('#edit-main-camera').click()
    expect(page.locator('#lens-label')).to_have_text('视野角（°）')
    fov=float(lens.input_value())
    lens.fill(str(fov+5))
    page.locator('#camera-lens button').click()
    expect(page.locator('#apply-transform')).to_be_enabled()
    assert frame.evaluate("id=>reviewCocos.inspect(id).lens.value",main)==fov+5
    page.locator('#undo-transform').click()
    expect(page.locator('#apply-transform')).to_be_enabled()
    assert frame.evaluate("id=>reviewCocos.inspect(id).lens.value",main)==fov
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    expect(page.locator('#main-preview')).to_be_visible()
    page.set_viewport_size({'width':1440,'height':960})
    page.locator('#pause-button').click()
    expect(overlay).to_be_hidden()
    frame.evaluate(cams + ".forEach(c => {c.enabled=false})")
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    expect(overlay).to_be_hidden()
    assert frame.evaluate('cc.director.isPaused()')
    page.locator('#file-input').set_input_files({'name':'DOM.html','mimeType':'text/html','buffer':b'<button id="tile">tile</button>'})
    expect(page.locator('#file-name')).to_have_text('DOM.html')
    expect(page.locator('#world-toggle')).to_be_disabled()
    expect(overlay).to_be_hidden()
    page.locator('#pick-button').click()
    live_frame(page).locator('#tile').click()
    expect(page.locator('#object-name')).to_have_text('button#tile')
    scale = page.locator('input[type=range][data-field=scale][data-axis=x]')
    # From a running DOM game, the slider first pauses and captures the current value.
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    page.locator('#transform-step').fill('1')
    scale.scroll_into_view_if_needed()
    rect = scale.bounding_box()
    x, y = rect['x'] + rect['width']/2, rect['y'] + rect['height']/2
    page.mouse.move(x,y)
    page.mouse.down()
    page.mouse.move(x+rect['width']*.35,y,steps=8)
    page.mouse.up()
    expect(page.locator('#undo-transform')).to_be_enabled()
    expect(page.locator('#pause-label')).to_have_text('继续')
    scale_x=float(page.locator('#transform-scale-x').input_value())
    assert scale_x>1 and scale_x.is_integer()
    assert len([r for r in read_export(page)['sessions'][0]['records'] if r.get('input')=='slider'])==1
    draft=verify_number_draft(page)
    touch=verify_touch_number(page)
    return {'mainCamera':initial['path'],'worldPick':target['name'],'defaultWorldOnPause':True,
            'observerMultiPick':targets,'jitterClickPicksWithoutMovingCamera':True,'dragNavigatesWithoutSelecting':True,
            'noCameraFallsBackToPausedGame':True,'gameVsThumbnailMeanRGBError':comparison,
            'worldVsGameMeanRGBDifference':visual_delta,'cameraEditMeanRGBDifference':changed,
            'previewStableDuringNavigation':True,'pauseFrameStable':True,'sliderSteps':[1,.25],
            'cancelRestored':True,'orthoLensUndo':True,'perspectiveFixtureFovUndo':True,'projectCameraGizmoUndo':True,
            'focusSelected':True,'mobileWidth':390,'resumeRestoredCameraCount':count,'domScaleAfterDrag':scale_x,
            'cameraNumberDrag':number_drag,'numberDraft':draft,'touchNumberDrag':touch}


if __name__ == '__main__':
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument('--html',type=Path,default=WORKBENCH)
    parser.add_argument('--game', type=Path, required=True, help='Local self-contained RV repair level HTML with RepairTripFlow')
    parser.add_argument('--out',type=Path,help='Optional folder for verification JSON and screenshot')
    args=parser.parse_args()
    if not args.game.is_file():
        parser.error(f"Fixture does not exist: {args.game}")
    if args.out:
        args.out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',args=['--enable-unsafe-swiftshader'])
        page=browser.new_page(offline=True,viewport={'width':1440,'height':960})
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(args.html.resolve().as_uri(),wait_until='domcontentloaded')
        try:
            report=verify(page,args.game.resolve(),args.out)
            assert not errors, errors
            report.update(offline=True,browser=browser.version,sha256=hashlib.sha256(args.html.read_bytes()).hexdigest(),pageErrors=errors)
            if args.out:
                (args.out/'verification.json').write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding='utf8')
            print(json.dumps(report,ensure_ascii=False))
        finally:
            browser.close()

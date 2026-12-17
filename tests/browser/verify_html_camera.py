"""Test a late-bound HTML camera, real Three.js and optionally the standalone RV game."""
import argparse
import base64
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from review_test_support import ROOT, WORKBENCH, live_frame, read_export
from verify_world_camera import difference, drag, preview


STYLE = '<!doctype html><style>body{margin:0}canvas{display:block;width:100vw;height:100vh}</style>'
CUSTOM = STYLE + """<canvas></canvas><script>
const item = {id:'flag',name:'Flag',path:'Flag',visible:true,position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]};
window.playableReviewScene = {
  nodes:()=>[item], inspect:()=>item, pick:()=>null, transform(){},
};
const home = {eye:[0,3,4],target:[0,0,0],fov:50};
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
let lastView, steps=0;
function tick(){ steps++; requestAnimationFrame(tick); }
tick();
setTimeout(() => {
  window.playableReviewCamera = {
    canvas,
    read:()=>home,
    draw(view){
      lastView = view;
      ctx.fillStyle = view ? '#55aeef' : '#85587a';
      ctx.fillRect(0,0,canvas.width,canvas.height);
    },
    pick:(x,y,view)=> x>0 && y>0 && view===lastView ? 'flag' : null,
    focus:id=>id==='flag' ? [1,2,3] : null,
  };
},100);
</script>"""


def three_fixture():
    vendor = (ROOT / 'vendor/three/preview-0.171.0.js').read_text(encoding='utf8')
    return STYLE + '<body><script>' + vendor.replace('</script', '<\\/script') + """</script><script>
const T = ReviewThree, scene = new T.Scene(), renderer = new T.WebGLRenderer();
const camera = new T.PerspectiveCamera(48, innerWidth/innerHeight, 0.1, 100);
camera.position.set(0,3,8);
camera.lookAt(0,0,0);
renderer.setSize(innerWidth,innerHeight);
document.body.append(renderer.domElement);
const geometry = new T.BufferGeometry();
geometry.setAttribute('position', new T.BufferAttribute(new Float32Array([-2,-2,1, 2,-2,1, 0,2,-1]),3));
scene.add(new T.Mesh(geometry,new T.MeshBasicMaterial({color:0x20ffee,side:T.DoubleSide})));
function tick(){ renderer.render(scene,camera); requestAnimationFrame(tick); }
tick();
</script>"""


def load(page, html, name, fixture):
    page.goto(html.resolve().as_uri())
    if isinstance(fixture, str):
        fixture = {'name': name + '.html', 'mimeType': 'text/html', 'buffer': fixture.encode()}
    page.locator('#file-input').set_input_files(fixture)
    expect(page.locator('#world-toggle')).to_be_enabled(timeout=30000)
    frame = live_frame(page)
    if name == 'rv':
        frame.evaluate('rv.mediaReady')
    if name in ('rv', 'three'):
        page.wait_for_function("Number(document.querySelector('#draw-value').textContent) > 0")
    page.locator('#pause-button').click()
    expect(page.locator('#world-overlay')).to_be_visible(timeout=10000)
    page.wait_for_function("document.querySelector('#main-image').naturalHeight > 0")
    return frame


def verify_bridge(page, html):
    frame = load(page, html, 'bridge', CUSTOM)
    overlay = page.locator('#world-overlay')
    count = frame.evaluate('steps')
    drag(page, overlay, 48, 22)
    frame.wait_for_function('lastView.eye[0] !== 0')
    page.locator('[data-nav=pan]').click()
    drag(page, overlay, 34, 17)
    frame.wait_for_function('lastView.target[0] !== 0')
    page.locator('#world-nearer').click()
    frame.wait_for_function('Math.hypot(...lastView.eye.map((v,i)=>v-lastView.target[i])) < 4.5')
    # The camera can pick a named object without exposing its geometry.
    overlay.hover()
    hover = page.locator('#viewport-preview > .pick-preview')
    expect(hover.locator('.pick-preview-label')).to_have_text('Flag')
    expect(hover.locator('.pick-preview-label')).to_be_visible()
    expect(hover.locator('.pick-preview-box')).to_be_hidden()
    expect(page.locator('#clear-selection')).to_be_disabled()
    overlay.click()
    expect(page.locator('#object-name')).to_have_text('Flag')
    page.locator('#world-focus').click()
    frame.wait_for_function("lastView.target.join() === '1,2,3'")
    page.locator('#world-reset').click()
    frame.wait_for_function("lastView.eye.join() === '0,3,4' && lastView.target.join() === '0,0,0'")
    assert frame.evaluate('steps') == count
    page.locator('#pause-button').click()
    expect(overlay).to_be_hidden()
    frame.wait_for_function('n => lastView === null && steps > n', arg=count)
    return {'orbit': True, 'pan': True, 'zoom': True, 'pick': True, 'focus': True, 'clockRestored': True}


def verify_scene(page, html, name, game, out):
    frame = load(page, html, name, game)
    overlay = page.locator('#world-overlay')
    expect(page.locator('#world-focus')).to_be_hidden()
    camera = (
        '() => {const c=rv.flow.player.sceneCamera; return [c.node.worldPosition,c.node.worldRotation,c.orthoHeight,c.fov,rv.flow.screen]}'
        if name == 'rv' else '() => [camera.position.toArray(),camera.quaternion.toArray(),camera.fov]'
    )
    main = frame.evaluate(camera)
    if name == 'three':
        overlay.hover()
        hover = page.locator('#viewport-preview > .pick-preview')
        expect(hover.locator('.pick-preview-box')).to_be_visible()
        expect(hover.locator('.pick-preview-label')).to_contain_text('Mesh')
        overlay.hover(position={'x': 20, 'y': 20})
        expect(hover).to_be_hidden()
    frozen = page.locator('#frame-value').inner_text()
    picture = page.locator('#game-frame')
    initial = picture.screenshot()
    thumb = preview(page)
    assert difference(initial, thumb) < 8
    drag(page, overlay, 95, 12)
    page.locator('#world-nearer').click()
    changed = picture.screenshot()
    delta = difference(initial, changed)
    assert delta > 3, (name, delta)
    assert preview(page) == thumb
    assert frame.evaluate(camera) == main
    assert page.locator('#frame-value').inner_text() == frozen
    if out:
        page.screenshot(path=out / (name + '-observer.png'))
    # The pause marker belongs to the actual game camera. Navigation should
    # neither overwrite it nor disappear when returning from that recording.
    marks = page.locator('#timeline-marks')
    expect(marks).to_be_enabled()
    marks.select_option(index=1)
    replay = page.locator('#timeline-image')
    expect(replay).to_be_visible()
    expect(replay).to_have_attribute('data-ready','true',timeout=30000)
    recorded = difference(initial, replay.screenshot())
    assert recorded < 10, (name, recorded)
    expect(page.locator('#world-tools')).to_be_hidden()
    page.locator('#timeline-live').click()
    expect(overlay).to_be_visible()
    assert difference(changed, picture.screenshot()) < 2
    page.locator('#note-text').fill('camera test')
    page.locator('#add-note').click()
    records = read_export(page)['sessions'][0]['records']
    note = next(row for row in records if row['kind'] == 'annotation')
    screenshot = base64.b64decode(note['screenshot']['dataUrl'].split(',')[1])
    assert difference(changed, screenshot) < 10, 'annotation should capture the current observer'
    page.locator('#world-reset').click()
    reset = difference(initial, picture.screenshot())
    assert reset < 2, reset
    page.locator('#world-farther').click()
    page.locator('#edit-main-camera').click()
    expect(overlay).to_be_hidden()
    assert difference(initial, picture.screenshot()) < 2
    assert frame.evaluate(camera) == main
    page.locator('#world-toggle').click()
    expect(overlay).to_be_visible()
    page.locator('#pause-button').click()
    expect(overlay).to_be_hidden()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    page.wait_for_function("old=>Number(document.querySelector('#frame-value').textContent)>Number(old)", arg=frozen)
    return {'meanRGBDifference': delta, 'resetDifference': reset, 'mainUnchanged': True,
            'pauseMarkerDifference': recorded, 'annotation': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument('--game', type=Path, help='Optional standalone RV HTML with WebGL and HUD canvases')
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 960})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.set_default_timeout(15000)
        report = {'bridge': verify_bridge(page, args.html)}
        report['three'] = verify_scene(page, args.html, 'three', three_fixture(), args.out)
        if args.game:
            report['rv'] = verify_scene(page, args.html, 'rv', args.game.resolve(), args.out)
        assert not errors, errors
        report.update(offline=True, browser=browser.version, pageErrors=errors)
        if args.out:
            (args.out / 'verification.json').write_text(json.dumps(report, indent=2), encoding='utf8')
        print(json.dumps(report))
        browser.close()

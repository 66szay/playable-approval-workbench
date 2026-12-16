"""No scene, camera or rewind bridge. Drive unmodified game inputs in offline Chrome."""
import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright, expect
from review_test_support import ROOT, WORKBENCH, live_frame
from verify_world_camera import difference, drag


BASE = """<!doctype html><style>body{margin:0}canvas{display:block;width:100vw;height:100vh}</style>
<canvas id="board" width="360" height="640"></canvas>
<script>(() => {
const surface = document.querySelector('canvas');
let score=0, steps=0, gameRandom=0;
surface.addEventListener('pointerdown', e => {
  score += e.clientX < innerWidth/2 ? 1 : 10;
  gameRandom = Math.random();
});
RENDERER
function update() {
  steps++;
  surface.dataset.state = JSON.stringify({score,steps,gameRandom});
  paint();
  requestAnimationFrame(update);
}
update();
})();</script>"""

CANVAS = """
const ctx = surface.getContext('2d');
function paint(){
  ctx.clearRect(0,0,360,640);
  ctx.fillStyle = score > 9 ? '#d65b21' : '#01b888';
  ctx.fillRect(45,250,90,140);
  ctx.fillStyle = '#ffe065';
  ctx.beginPath(); ctx.arc(270,320,54,0,Math.PI*2); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 48px sans-serif';
  ctx.fillText(String(score),148,112);
}
"""

THREE = """
const T = ReviewThree, world = new T.Scene();
const display = new T.WebGLRenderer({canvas:surface});
const eye = new T.PerspectiveCamera(48,360/640,.1,100);
eye.position.z=4;
const geometry = new T.BufferGeometry();
geometry.setAttribute('position',new T.BufferAttribute(new Float32Array([
  -.26,-.48,0, .26,-.48,0, 0,.48,0
]),3));
function tile(name, color, x) {
  const mesh = new T.Mesh(geometry,new T.MeshBasicMaterial({color,side:T.DoubleSide}));
  mesh.name=name; mesh.position.x=x; world.add(mesh);
  return mesh;
}
const left=tile('Left tile',0xff3333,-.5);
tile('Right tile',0xffee33,.5);
function paint(){
  left.material.color.setHex(score>9?0x2244ff:0xff3333);
  display.render(world,eye);
}
"""

WEBGL = """
const gl=surface.getContext('webgl');
function shader(type, code){
  const s=gl.createShader(type);gl.shaderSource(s,code);gl.compileShader(s);return s;
}
const p=gl.createProgram();
gl.attachShader(p,shader(gl.VERTEX_SHADER,
 'attribute vec3 aPosition; uniform mat4 uProjection, uModelView; void main(){gl_Position=uProjection*uModelView*vec4(aPosition,1.0);}'));
gl.attachShader(p,shader(gl.FRAGMENT_SHADER,
 'precision mediump float; uniform vec3 tint; void main(){gl_FragColor=vec4(tint,1.0);}'));
gl.linkProgram(p); gl.useProgram(p);
const v=gl.getAttribLocation(p,'aPosition');
gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-.26,-.48,0,.26,-.48,0,0,.48,0]),gl.STATIC_DRAW);
gl.vertexAttribPointer(v,3,gl.FLOAT,false,0,0);gl.enableVertexAttribArray(v);
const projection=gl.getUniformLocation(p,'uProjection'), mv=gl.getUniformLocation(p,'uModelView'),
  color=gl.getUniformLocation(p,'tint');
const f=1/Math.tan(24*Math.PI/180);
gl.uniformMatrix4fv(projection,false,[f*640/360,0,0,0,0,f,0,0,0,0,-1.002,-1,0,0,-.2002,0]);
gl.clearColor(.04,.06,.08,1);
function draw(x,r,g,b) {
  gl.uniformMatrix4fv(mv,false,[1,0,0,0,0,1,0,0,0,0,1,0,x,0,-4,1]);
  gl.uniform3f(color,r,g,b);
  gl.drawArrays(gl.TRIANGLES,0,3);
}
function paint() {
  gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  draw(-.5,score>9?.2:1,.3,score>9?1:.1);
  draw(.5,.9,1,.2);
}
"""


def fixture(kind):
    renderer = {'canvas': CANVAS, 'three': THREE, 'webgl': WEBGL,
                'webgl2': WEBGL.replace("getContext('webgl')", "getContext('webgl2')")}[kind]
    if kind == 'three':
        # The library and all renderer, scene, and lens references are private.
        library = (ROOT / 'vendor/three/preview-0.171.0.js').read_text(encoding='utf8')
        renderer = library.replace('</script', '<\\/script') + ';\n' + renderer
    html = BASE.replace('RENDERER', renderer)
    assert 'playableReview' not in html
    return {'name': kind + '.html', 'mimeType': 'text/html', 'buffer': html.encode()}


def state(page):
    return live_frame(page).locator('canvas').evaluate('el => JSON.parse(el.dataset.state)')


def point(page, selector, u, ctrl=False):
    box = page.locator(selector).bounding_box()
    if ctrl:
        page.keyboard.down('Control')
    try:
        page.mouse.click(box['x'] + box['width'] * u, box['y'] + box['height'] * .5)
    finally:
        if ctrl:
            page.keyboard.up('Control')


def checkpoint(page, expected):
    live_frame(page).wait_for_function(
        'n => JSON.parse(document.querySelector("canvas").dataset.state).score === n', arg=expected)
    prior = page.evaluate('samples.findLast(s=>s.stop)?.serial || 0')
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    # Encoders can finish out of order. Wait for this pause, not any prior
    # pause or an older ordinary image delivered after the pause image.
    page.wait_for_function('id=>samples.some(s=>s.stop && s.serial>id)', arg=prior)
    snapshot = page.evaluate('id=>samples.find(s=>s.stop && s.serial>id)',prior)
    expect(page.locator('#timeline-seek')).to_have_attribute('max',str(snapshot['ms']))
    assert snapshot['replay'] and snapshot['canRestore'], snapshot
    snapshot['state'] = state(page)
    assert snapshot['state']['score'] == expected
    return snapshot


def resume(page):
    step = state(page)['steps']
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    live_frame(page).wait_for_function(
        'n => JSON.parse(document.querySelector("canvas").dataset.state).steps > n', arg=step)


def restore(page, sample):
    loc = page.locator
    old = live_frame(page)
    loc('#timeline-seek').evaluate("""(r, time) => {
        r.value = time; r.dispatchEvent(new Event('input',{bubbles:true}));
    }""", sample['ms'])
    expect(loc('#timeline-image')).to_have_attribute('data-serial', str(sample['serial']))
    expect(loc('#timeline-restore')).to_be_enabled()
    loc('#timeline-restore').click()
    page.wait_for_function("""() => !document.body.hasAttribute('data-replay') ||
        document.querySelector('#toast')?.textContent.includes('回溯失败')""")
    assert not loc('body[data-replay]').count(), loc('#toast').inner_text()
    expect(loc('#pause-label')).to_have_text('继续')
    expect(loc('#pick-button')).to_have_attribute('aria-pressed', 'true')
    expect(loc('#frame-value')).to_have_text(str(sample['frame']))
    expect(loc('#timeline-seek')).to_have_attribute('max', str(sample['ms']))
    assert state(page) == sample['state'], (state(page), sample['state'])
    page.wait_for_timeout(130)
    assert old.is_detached()
    assert state(page) == sample['state']


def inspect(page, kind):
    loc = page.locator
    frozen = state(page)
    selection = loc('.tree-item[aria-pressed=true]')
    def pick_pair(surface):
        point(page, surface, .25)
        expect(selection).to_have_count(1)
        point(page, surface, .75, True)
        expect(selection).to_have_count(2)
        expect(loc('#selection-box')).to_be_visible()
        expect(loc('.selection-peer')).to_have_count(1)
        names = selection.evaluate_all('items=>items.map(el=>el.lastElementChild.textContent)')
        if kind == 'three':
            assert set(names) == {'Left tile','Right tile'}, names
        elif kind.startswith('webgl'):
            assert all('WebGL 绘制项' in n for n in names), names
        else:
            assert any('圆形' in n for n in names), names
        assert frozen == state(page)
        loc('#clear-selection').click()
    pick_pair('#game-frame')
    if kind == 'canvas':
        return
    expect(loc('#world-toggle')).to_be_enabled()
    loc('#world-toggle').click()
    overlay = loc('#world-overlay')
    expect(overlay).to_be_visible()
    pick_pair('#world-overlay')
    before = loc('#game-frame').screenshot()
    drag(page, overlay, 100, 35)
    loc('#world-nearer').click()
    changed = loc('#game-frame').screenshot()
    delta = difference(before, changed)
    assert delta > 1, delta
    loc('#world-reset').click()
    expect(overlay).to_be_visible()
    assert difference(before, loc('#game-frame').screenshot()) < 2
    assert state(page) == frozen
    loc('#world-toggle').click()
    expect(overlay).to_be_hidden()
    if kind.startswith('webgl'):
        assert live_frame(page).evaluate('kind=>board.getContext(kind).getError()',kind) == 0
    return round(delta, 2)


def verify(page, kind):
    loc = page.locator
    page.evaluate('samples.length = 0')
    loc('#file-input').set_input_files(fixture(kind))
    expect(loc('#file-name')).to_have_text(kind + '.html')
    expect(loc('#timeline-prev')).to_be_enabled()
    if kind != 'canvas':
        expect(loc('#world-toggle')).to_be_enabled()
    point(page, '#game-frame', .25)
    target = checkpoint(page, 1)
    resume(page)
    point(page, '#game-frame', .75)
    checkpoint(page, 11)
    restore(page, target)
    delta = inspect(page, kind)
    resume(page)
    point(page, '#game-frame', .25)
    branch = checkpoint(page, 2)
    assert branch['serial'] > target['serial']
    restore(page, target)
    resume(page)
    point(page, '#game-frame', .75)
    final = checkpoint(page, 11)
    assert final['serial'] > branch['serial']
    loc('#close-game').click()
    return {'target':target, 'cameraDelta':delta, 'selected':2,
            'branch':branch['state']['score'], 'secondRestore':final['state']['score']}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument('--kind', choices=['canvas','three','webgl','webgl2'])
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        page = browser.new_page(offline=True, viewport={'width':1440,'height':940})
        page.set_default_timeout(13000)
        errors = []
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(args.html.resolve().as_uri())
        page.evaluate("""() => {
          window.samples=[];
          window.addEventListener('message',({source,data})=>{
            if(data?.type !== 'recordedFrame' || source !== document.querySelector('#game-frame')?.contentWindow) return;
            const {serial,metrics,stop,replay,canRestore}=data.payload;
            samples.push({serial,ms:metrics.elapsedMs,frame:metrics.frame,stop,replay,canRestore});
          });
        }""")
        result = {}
        for kind in ([args.kind] if args.kind else ['canvas','three','webgl','webgl2']):
            result[kind] = verify(page, kind)
        assert not errors, errors
        print(json.dumps({**result,'offline':True,'browser':browser.version}))
        browser.close()

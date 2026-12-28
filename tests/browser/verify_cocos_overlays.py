"""A sandboxed srcdoc in a Cocos modal must participate in pause and history."""

import argparse
import io
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, live_frame
from verify_state_2d import MEASURE, OBSERVE


# Only the Creator director and a single transform are simulated. The workbench
# discovers the scene, captures it and performs paused redraws through its adapter.
GAME = b"""<!doctype html><style>
body{margin:0}canvas,iframe{display:block;width:100vw;height:100vh;border:0}
dialog{inset:0;max-width:none;max-height:none;margin:0;padding:0;border:0}
dialog::backdrop{background:#000a}
button{position:absolute;right:5%;top:5%}
</style><canvas width="320" height="640"></canvas><script>
const canvas=document.querySelector('canvas'), ctx=canvas.getContext('2d');
const vec=(x=0,y=0,z=0,w=1)=>({x,y,z,w,set(x,y,z,w){Object.assign(this,{x,y,z,w})}});
const scene={uuid:'root',name:'Game',isValid:true,children:[],active:true,activeInHierarchy:true,
    _active:true,_activeInHierarchy:true,_lpos:vec(),_lrot:vec(),_lscale:vec(1,1,1),
    eulerAngles:vec(),worldPosition:vec(),invalidateChildren(){},getComponentsInChildren:()=>[]};
function paint(){
    ctx.fillStyle=scene._lpos.x?'#555555':'#2040e0';
    ctx.fillRect(0,0,320,640);
    ctx.clearRect(0,0,40,40);
}
let paused=false, endFrame;
const director={root:{device:{},frameMove:paint},getScene:()=>scene,on:(_,cb)=>endFrame=cb,
    pause:()=>paused=true,resume:()=>paused=false,isPaused:()=>paused,
    tick(){paint();endFrame?.()}};
window.cc={ENGINE_VERSION:'3.8.8',Director:{EVENT_END_FRAME:'end'},director,game:{canvas}};
function loop(){director.tick(1/60);requestAnimationFrame(loop)}
loop();

// Force state-only seeks before victory, then restore real PNG encoding.
const encode=OffscreenCanvas.prototype.convertToBlob;
OffscreenCanvas.prototype.convertToBlob=()=>Promise.reject(Error('skip early PNG'));
window.win=()=>{
    OffscreenCanvas.prototype.convertToBlob=encode;
    scene._lpos.x=1;
    const modal=document.createElement('dialog'), frame=document.createElement('iframe');
    frame.setAttribute('sandbox','allow-scripts');
    frame.srcdoc=`<!doctype html><style>body{margin:0}canvas{display:block;width:100vw;height:100vh}</style>
      <canvas width="320" height="640"></canvas><script>
      const ctx=document.querySelector('canvas').getContext('2d');
      window.ticks=0;window.color='#e04020';
      window.installs=0;
      addEventListener('click',e=>{if(e.isTrusted)window.installs++});
      function animate(){
          ctx.fillStyle=color;ctx.fillRect(0,0,320,640);
          ctx.clearRect(++ticks%300,10,20,20);
          requestAnimationFrame(animate);
      }
      animate();<\\/script>`;
    const replay=document.createElement('button');
    replay.textContent='Replay';
    modal.append(frame,replay);
    document.body.append(modal);
    modal.showModal();
    replay.focus();
};
</script>"""


def check(page, html, out):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(html.resolve().as_uri())
    page.evaluate(OBSERVE)
    loc = page.locator
    loc('#file-input').set_input_files({'name': 'game.html', 'mimeType': 'text/html', 'buffer': GAME})
    page.wait_for_function("samples.some(s=>s.method==='cocos')")
    game = live_frame(page)

    def sample():
        count = page.evaluate('samples.length')
        page.wait_for_function('n=>samples.length>=n+5', arg=count)
        result = page.evaluate('samples.at(-2)')
        assert result['method'] == 'cocos', result
        return result

    def pixel(selector, label):
        data = loc(selector).screenshot(path=out / (label + '.png') if out else None)
        with Image.open(io.BytesIO(data)) as image:
            return image.convert('RGB').getpixel((image.width // 2, image.height // 2))

    early = sample()
    game.evaluate('win()')
    frame = game.locator('dialog[open] iframe')
    child = frame.element_handle().content_frame()
    child.wait_for_function('window.ticks>4')
    assert frame.evaluate("e=>e.sandbox.value==='allow-scripts' && !e.contentDocument")
    victory = sample()
    child.evaluate("color='#20c060'")
    sample()
    # Activate these controls without moving browser focus into the host page.
    loc('#pause-button').evaluate('button=>button.click()')
    page.wait_for_function('samples.at(-1).stop')
    stop = page.evaluate('samples.at(-1)')
    assert game.evaluate('cc.director.isPaused()')
    assert game.evaluate("document.activeElement===document.querySelector('button')")
    live = pixel('#game-frame', 'live')
    ticks = child.evaluate('ticks')
    page.wait_for_timeout(200)
    paused = child.evaluate('ticks')

    assert page.evaluate(MEASURE, [early])[0]['method'] == 'cocos'
    expect(loc('#timeline-picture')).to_be_hidden()
    before = pixel('#timeline-image', 'early')
    assert page.evaluate(MEASURE, [victory])[0]['method'] == 'cocos'
    expect(loc('#timeline-picture')).to_be_visible()
    recorded = pixel('#timeline-picture', 'victory')
    # Select the exact pause marker even if an automatic sample shares its time.
    loc('#timeline-marks').select_option(str(stop['serial']))
    expect(loc('#timeline-screen')).to_have_attribute('data-rendered', str(stop['serial']))
    expect(loc('#timeline-picture')).to_be_visible()
    latest = pixel('#timeline-picture', 'stop')
    history = child.evaluate('ticks')
    loc('#timeline-live').evaluate('button=>button.click()')
    expect(loc('#timeline-screen')).to_be_hidden()
    assert live_frame(page) == game and not child.is_detached()
    game.wait_for_function("""() => document.querySelector('dialog').matches(':modal') &&
        document.activeElement===document.querySelector('button') &&
        cc.director.getScene()._lpos.x===1 && cc.director.isPaused()""", polling=50)
    assert pixel('#game-frame', 'restored') == live == (32, 192, 96)
    restored = child.evaluate('ticks')
    # The child has an independent input path even with the main game paused.
    box = frame.bounding_box()
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    page.mouse.click(x, y)
    assert child.evaluate('installs') == 0
    loc('#pause-button').click()
    child.wait_for_function('n=>ticks>n', arg=restored, polling=50)
    page.mouse.click(x, y)
    assert child.evaluate('installs') == 1
    assert not game.evaluate('cc.director.isPaused()')
    print(dict(live=live, early=before, victory=recorded, stop=latest,
               animation=[ticks, paused, history, restored]))
    assert ticks == paused == history == restored, 'child animation ran during pause or history'
    assert before == (32, 64, 224), 'live modal or backdrop covered the state-only redraw'
    assert recorded == (224, 64, 32), 'recorded PNG did not preserve the earlier victory canvas'
    assert latest == live, 'pause PNG differs from the live victory canvas'
    assert not errors, errors


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 940})
        page.set_default_timeout(10000)
        check(page, args.html, args.out)
        browser.close()

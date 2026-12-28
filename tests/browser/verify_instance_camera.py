"""Offline WebGL2 instancing. Verify actual model hits before and after a rewind."""

import argparse
import base64
import hashlib
import io
import json
import re
import time
from pathlib import Path

from PIL import Image, ImageFilter
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, drag_axis, live_frame
from verify_world_camera import difference

# The red cube is in front of the larger blue cube, submitted first. Test one
# ray where both overlap and one where just the blue model is visible. The
# renderer and all WebGL objects are private. Only gameplay counters are public.
FIXTURE = b"""<!doctype html><style>
body{margin:0} canvas{display:block;width:100vw;height:100vh}
</style><canvas id="stage" width="420" height="720"></canvas>
<script>
(()=>{
  const out=document.querySelector('canvas'), ctx=out.getContext('2d');
  const layer=SURFACE;
  layer.width=layer.height=320;
  const g=layer.getContext('webgl2',{preserveDrawingBuffer:false});
  const program=g.createProgram();
  function add(type,src){
    const shader=g.createShader(type);
    g.shaderSource(shader,src);
    g.compileShader(shader);
    if(!g.getShaderParameter(shader,g.COMPILE_STATUS))throw Error(g.getShaderInfoLog(shader));
    g.attachShader(program,shader);
  }
  add(g.VERTEX_SHADER,`#version 300 es
  layout(location=3) in vec3 corner;
  layout(location=1) in vec4 shape;
  layout(location=7) in vec3 pigment;
  uniform mat4 clip;
  out vec3 shade;
  void main(){
    gl_Position=clip*vec4(shape.xyz+corner*shape.w-vec3(0.,0.,DISTANCE),1.);
    shade=pigment;
  }`);
  add(g.FRAGMENT_SHADER,`#version 300 es
  precision highp float;
  in vec3 shade;
  out vec4 pixel;
  void main(){pixel=vec4(shade,1.);}`);
  g.linkProgram(program);
  if(!g.getProgramParameter(program,g.LINK_STATUS))throw Error(g.getProgramInfoLog(program));
  g.useProgram(program);
  const corners=[];
  for(let i=0;i<3;i++)for(let side of [-1,1])for(let n of [0,1,2,2,1,3]){
    const v=[side, (n&1)?1:-1, (n&2)?1:-1];
    corners.push(v[i],v[(i+1)%3],v[(i+2)%3]);
  }
  let shapeBuffer;
  function data(index,size,rows,step){
    const buffer=g.createBuffer();
    if(index===1)shapeBuffer=buffer;
    g.bindBuffer(g.ARRAY_BUFFER,buffer);
    g.bufferData(g.ARRAY_BUFFER,new Float32Array(rows),index===1?g.DYNAMIC_DRAW:g.STATIC_DRAW);
    g.enableVertexAttribArray(index);
    g.vertexAttribPointer(index,size,g.FLOAT,false,0,0);
    g.vertexAttribDivisor(index,step);
  }
  g.bindVertexArray(g.createVertexArray());
  data(3,3,corners,0);
  data(1,4,[-.41,.05,.41,.145, -.41,.05,-.38,.335, .46,-.13,.12,.255],1);
  data(7,3,[1,.10,.12, .1,.3,1, .06,.95,.18],1);
  g.uniformMatrix4fv(g.getUniformLocation(program,'clip'),false,
    PROJECTION);
  g.enable(g.DEPTH_TEST);
  g.clearColor(0,0,0,0);
  let steps=0,tick=0;
  out.addEventListener('pointerdown',()=>{
    steps++;
    // Move the front cube away in the future. A stale live ID pass would
    // incorrectly select the blue cube when inspecting the first action.
    if(steps===2){
      g.bindBuffer(g.ARRAY_BUFFER,shapeBuffer);
      g.bufferSubData(g.ARRAY_BUFFER,0,new Float32Array([.42]));
    }
  });
  function update(){
    g.viewport(0,0,320,320);
    g.clear(g.COLOR_BUFFER_BIT|g.DEPTH_BUFFER_BIT);
    g.drawArraysInstanced(g.TRIANGLES,0,36,3);
    ctx.fillStyle=steps==1?'#1d2936':'#864826';
    ctx.fillRect(0,0,420,720);
    ctx.save();
    ctx.translate(12,17);
    ctx.drawImage(layer,40,144,320,320);
    ctx.restore();
    out.dataset.state=JSON.stringify({steps,tick:++tick,glError:g.getError()});
    requestAnimationFrame(update);
  }
  update();
})();
</script>"""


def fixture(perspective):
    if perspective:
        layer = b'new OffscreenCanvas(320,320)'
        distance = b'3.5'
        matrix = b'[3.5,0,0,0, 0,3.5,0,0, 0,0,-1.020202,-1, 0,0,-.20202,0]'
    else:
        layer = b"document.createElement('canvas')"
        distance = b'0.'
        matrix = b'[1,0,0,0, 0,1,0,0, 0,0,-.75,0, 0,0,0,1]'
    return FIXTURE.replace(b'SURFACE', layer).replace(b'DISTANCE', distance).replace(b'PROJECTION', matrix)


def state(page):
    return live_frame(page).locator('#stage').evaluate('el => JSON.parse(el.dataset.state)')


def save(page, out, name):
    if out:
        page.screenshot(path=out / (name + '.png'))


def coordinates(page, u, v):
    target = page.locator('#game-frame').bounding_box()
    return target['x'] + target['width'] * u, target['y'] + target['height'] * v


def click_at(page, u, v, ctrl=False):
    x, y = coordinates(page, u, v)
    if ctrl:
        page.keyboard.down('Control')
    try:
        page.mouse.click(x, y)
    finally:
        if ctrl:
            page.keyboard.up('Control')
    return x, y


def visible_pair(image, brick, original):
    # Choose interior pixels from the rendered image without calling any
    # workbench picking method. The RV has a wide turquoise roof plate.
    im = Image.open(io.BytesIO(image)).convert('RGB')
    w, h = im.size
    if not brick and original:
        # Hit the front cube, then the lower exposed edge of the blue cube.
        # The floating annotation button covers its right edge after a selection.
        return [((52 + 160 * (1 + x)) / 420, (161 + 160 * (1 - y)) / 720)
                for x, y in [(-.41, .05), (-.41, -.21)]]

    def candidates(test):
        mask = Image.new('L', im.size)
        colors = im.get_flattened_data() if hasattr(im, 'get_flattened_data') else im.getdata()
        mask.putdata([255 if test(*px) else 0 for px in colors])
        mask = mask.filter(ImageFilter.MinFilter(5))
        points = [
            (x, y)
            for x in range(5, w - 5)
            for y in range(int(0.12 * h), int(0.64 * h))
            if mask.getpixel((x, y))
        ]
        assert len(points) > 15, ('Too few visible model pixels', len(points))
        return points

    if brick:
        points = candidates(
            lambda r, g, b: g > 95 and g > r * 1.45 and b > r * 1.45 and g > 0.95 * b and b > 0.73 * g
        )
        pair = [points[len(points) // 5], points[4 * len(points) // 5]]
    else:
        left = candidates(lambda r, g, b: b > 160 and b > 1.6 * max(r, g))
        right = candidates(lambda r, g, b: g > 160 and g > 1.6 * max(r, b))
        pair = [left[len(left) // 2], right[len(right) // 2]]
    return [((x + 0.5) / w, (y + 0.5) / h) for x, y in pair]


def pick_models(page, points, button=False):
    loc = page.locator
    selection = loc('.tree-item[aria-pressed=true]')
    preview = loc('#viewport-preview > .pick-preview')
    if button:
        loc('#pick-multiple').click()
        expect(loc('#pick-multiple')).to_have_attribute('aria-pressed', 'true')
    page.mouse.move(1, 1)
    expect(preview).to_be_hidden()
    ids = []
    for i, (u, v) in enumerate(points):
        page.mouse.move(*coordinates(page, u, v))
        expect(preview.locator('.pick-preview-box')).to_be_visible()
        if ids:
            expect(preview).not_to_have_attribute('data-node-id', ids[-1])
        predicted = preview.get_attribute('data-node-id')
        name = preview.locator('.pick-preview-label').inner_text()
        expect(selection).to_have_count(i)
        x, y = click_at(page, u, v, ctrl=bool(i and not button))
        expect(selection).to_have_count(i + 1)
        expect(loc('#selection-box')).to_be_visible()
        primary = loc('.tree-row.primary-selection .tree-item')
        selected = primary.get_attribute('data-node-id')
        assert selected == predicted, (selected, predicted)
        expect(loc('#selection-label')).to_have_text(name)
        assert re.fullmatch(r'instance:\d+', selected or ''), (selected, primary.inner_text())
        assert selected not in ids
        ids.append(selected)
        box = loc('#selection-box').bounding_box()
        assert (
            box['x'] - 2 <= x <= box['x'] + box['width'] + 2
            and box['y'] - 2 <= y <= box['y'] + box['height'] + 2
        ), (box, x, y)
    expect(loc('#object-name')).to_have_text('已选 2 个对象')
    expect(loc('.selection-peer')).to_be_visible()
    assert set(selection.evaluate_all('els => els.map(el=>el.dataset.nodeId)')) == set(ids)
    assert all(
        item['kind'] == 'webgl-draw' for item in page.evaluate('ids=>ids.map(id=>nodesById.get(id))', ids)
    )
    if button:
        loc('#pick-multiple').click()
    return ids


def check_camera(page, brick, out, label):
    loc = page.locator
    frame = live_frame(page)
    frozen = state(page)
    clock = frame.evaluate('performance.now()')
    overlay = loc('#world-overlay')
    expect(loc('#world-toggle')).to_be_enabled()
    expect(overlay).to_be_visible()
    expect(loc('#main-image')).to_be_visible()
    # Request a fresh tree from the active game. The first candidate tree
    # can arrive while the host is still promoting its temporary iframe.
    page.evaluate('nodesById.clear()')
    loc('#refresh-tree').click()
    page.wait_for_function("Array.from(nodesById.keys()).some(id=>String(id).startsWith('instance:'))")
    count = page.evaluate(
        "Array.from(nodesById.keys()).filter(id=>String(id).startsWith('instance:')).length"
    )
    assert count > 100 if brick else count == 3, count

    def shot():
        return loc('#game-frame').screenshot()

    def drag(dx, dy, button):
        box = overlay.bounding_box()
        x, y = box['x'] + 0.47 * box['width'], box['y'] + 0.46 * box['height']
        page.mouse.move(x, y)
        page.mouse.down(button=button)
        page.mouse.move(x + dx, y + dy, steps=4)
        expect(loc('#viewport-preview > .pick-preview')).to_be_hidden()
        page.mouse.up(button=button)

    def changed(prev):
        end = time.monotonic() + 4
        while True:
            image = shot()
            delta = difference(prev, image)
            if delta > 0.7:
                return image, round(delta, 2)
            assert time.monotonic() < end, ('Camera did not move', delta, loc('#toast').text_content())

    def reset():
        end = time.monotonic() + 4
        while True:
            diff = difference(initial, shot())
            if diff < 0.5:
                return round(diff, 2)
            assert time.monotonic() < end, ('Camera did not reset', diff)

    initial = shot()
    points = visible_pair(initial, brick, True)
    if not brick:
        # Both cubes occupy this exact pixel. The observer camera should
        # agree with its hover preview, even when the front cube is opaque.
        bottom = loc('#pick-bottom')
        preview = loc('#viewport-preview > .pick-preview')
        selection = loc('.tree-row.primary-selection .tree-item')
        for active, expected in [('true', 'instance:2'), ('false', 'instance:1')]:
            bottom.click()
            expect(bottom).to_have_attribute('aria-pressed', active)
            page.mouse.move(*coordinates(page, *points[0]))
            expect(preview).to_have_attribute('data-node-id', expected)
            click_at(page, *points[0])
            expect(selection).to_have_attribute('data-node-id', expected)
            if active == 'true':
                save(page, out, label + '-through')
        page.keyboard.down('Alt')
        try:
            click_at(page, *points[0])
            expect(selection).to_have_attribute('data-node-id', 'instance:2')
        finally:
            page.keyboard.up('Alt')
        loc('#clear-selection').click()
    ids = pick_models(page, points)
    if not brick:
        assert ids == ['instance:1', 'instance:2'], ('Occlusion mismatch', ids)
    save(page, out, label + '-models')
    focus_before = shot()
    page.keyboard.press('f')
    _, focus_delta = changed(focus_before)
    save(page, out, label + '-focus')
    page.keyboard.press('0')
    loc('#clear-selection').click()
    reset()
    drag(70, -24, 'left')
    rotated, orbit_delta = changed(initial)
    # Pick again from the rotated view. Use the sticky multi-select command
    # instead of Ctrl, then verify camera translation and zoom independently.
    rotated_ids = pick_models(page, visible_pair(rotated, brick, False), button=True)
    save(page, out, label + '-orbit')
    loc('#clear-selection').click()
    drag(-18, 13, 'right')
    panned, pan_delta = changed(rotated)
    overlay.hover()
    page.mouse.wheel(0, -140)
    _, zoom_delta = changed(panned)
    loc('#world-reset').click()
    reset_delta = reset()
    loc('#edit-main-camera').click()
    expect(overlay).to_be_hidden()
    assert frame.evaluate('performance.now()') == clock
    assert state(page) == frozen
    save(page, out, label + '-main')
    return {
        'instances': count,
        'points': points,
        'selected': ids,
        'afterOrbit': rotated_ids,
        'clock': clock,
        'pixelDelta': {
            'focus': focus_delta,
            'orbit': orbit_delta,
            'pan': pan_delta,
            'zoom': zoom_delta,
            'reset': reset_delta,
        },
    }


def check_history_edits(page, out):
    """The red cube starts above the blue one. Compare the actual independent
    colour pass with clicks through the depth-tested pick pass on the same frame."""
    loc = page.locator
    layer = live_frame(page).locator('html > canvas')
    applied = loc('#timeline-screen[data-edited]:not([data-edit-pending])')
    reset = loc('#timeline-screen:not([data-edited]):not([data-edit-pending])')
    selected = loc('#tree-list .primary-selection .tree-item')
    eye = loc('#tree-list .primary-selection .tree-visibility')

    def snapshot():
        # Read the independent canvas, excluding the selection box and handles.
        encoded = layer.evaluate("c => c.toDataURL('image/png').split(',')[1]")
        return base64.b64decode(encoded)

    def red_box(png):
        im = Image.open(io.BytesIO(png)).convert('RGB')
        mask = im.getchannel('R').point(lambda r: 255 if r > 210 else 0)
        box = mask.getbbox()
        if box:
            l, t, r, b = box
            return ((l + r) / (2 * im.width), (t + b) / (2 * im.height), r - l, b - t)

    def click_model(point, expected):
        rect = loc('#timeline-image').bounding_box()
        x, y = point[:2]
        page.mouse.click(rect['x'] + rect['width'] * x, rect['y'] + rect['height'] * y)
        expect(selected).to_have_attribute('data-node-id', expected)

    loc('#tree-search').fill('')
    expect(selected).to_have_attribute('data-node-id', 'instance:1')
    original = snapshot()
    start = red_box(original)
    assert start
    loc('#pick-bottom').click()
    click_model(start, 'instance:2')
    save(page, out, 'history-through')
    loc('#pick-bottom').click()
    click_model(start, 'instance:1')
    assert difference(original, snapshot()) < .1
    width = loc('#timeline-image').bounding_box()['width']
    loc('button[data-tool=move]').click()
    drag_axis(page, 'move', 'xy', width * .24, 0)
    expect(applied).to_be_visible()
    moved = snapshot()
    end = red_box(moved)
    assert end and .20 < end[0] - start[0] < .28, (start, end)
    save(page, out, 'history-moved')
    loc('#pick-button').click()
    click_model(start, 'instance:2')
    click_model(end, 'instance:1')
    loc('#history-compare').click()
    expect(reset).to_be_visible()
    assert difference(original, snapshot()) < .1
    loc('#history-compare').click()
    expect(applied).to_be_visible()
    assert difference(moved, snapshot()) < .1
    eye.click()
    expect(eye).to_have_attribute('aria-pressed', 'false')
    expect(applied).to_be_visible()
    assert red_box(snapshot()) is None
    expect(loc('.history-box')).to_have_count(0)
    loc('#history-undo').click()
    expect(eye).to_have_attribute('aria-pressed', 'true')
    expect(applied).to_be_visible()
    assert difference(moved, snapshot()) < .1
    loc('#history-undo').click()
    expect(reset).to_be_visible()
    assert difference(original, snapshot()) < .1
    # Leave a changed model on screen while restoring. The adopted game and
    # the live camera checks below must still match the original checkpoint.
    loc('button[data-tool=scale]').click()
    drag_axis(page, 'scale', 'uniform', 24, -16)
    expect(applied).to_be_visible()
    scaled = red_box(snapshot())
    assert scaled and scaled[2] > start[2] * 1.2, (start, scaled)
    return {'original': start, 'moved': end, 'scaled': scaled, 'compareAndUndo': True}


def verify(page, game, out, perspective=False):
    loc = page.locator
    brick = bool(game)
    raw = game.read_bytes() if brick else fixture(perspective)
    assert b'playableReviewCamera' not in raw and b'playableReviewRewind' not in raw
    digest = hashlib.sha256(raw).hexdigest()
    page.evaluate("""()=>{
      window.samples=[];
      window.candidates=0;
      new MutationObserver(records=>{
        for(const r of records)for(const el of r.addedNodes)
          if(el.id==='replay-candidate') candidates++;
      }).observe(document.body,{childList:true,subtree:true});
      window.nodesById=new Map();
      addEventListener('message',e=>{
        if(e.source!==document.querySelector('#game-frame')?.contentWindow)return;
        const p=e.data?.payload;
        if(e.data?.type==='tree')window.nodesById=new Map(p.nodes.map(n=>[n.id,n]));
        if(e.data?.type==='recordedFrame')samples.push({serial:p.serial,ms:p.metrics.elapsedMs,
          frame:p.metrics.frame,stop:p.stop,replay:p.replay,method:p.localState,image:!!p.blob});
      });
    }""")
    loc('#file-input').set_input_files(
        game if brick else {'name': 'cubes.html', 'mimeType': 'text/html', 'buffer': raw}
    )
    expect(loc('#world-toggle')).to_be_enabled(timeout=30000)
    old = live_frame(page)
    if brick:
        old.wait_for_function('JSON.parse(document.querySelector("#stage").dataset.state).mode==="play"')
        box = loc('#game-frame').bounding_box()
        x, y = box['x'] + 0.5 * box['width'], box['y'] + 0.3 * box['height']
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + 55, y - 18, steps=6)
        page.mouse.up()

    def advance(lane, steps):
        frame = live_frame(page)
        if brick:
            frame.locator('.lane').nth(lane).click()
        else:
            click_at(page, 0.4, 0.35)
        frame.wait_for_function(
            'n=>JSON.parse(document.querySelector("#stage").dataset.state).steps===n', arg=steps
        )
        page.wait_for_timeout(360)
        assert not state(page).get('glError')

    advance(0, 1)
    page.keyboard.press('p')
    expect(loc('#pause-label')).to_have_text('继续')
    page.wait_for_function('samples.at(-1)?.stop')
    target = page.evaluate('samples.at(-1)')
    assert target['replay'] and target.get('method')=='webgl' and not target['image'], target
    card = loc(f'#timeline-keys .tl-key[data-serial="{target["serial"]}"] canvas')
    # The renderer retains a separate picture for the preview while the
    # recordedFrame protocol still carries only state. Verify the actual pixels.
    expect(card).to_have_attribute('data-kind', '录制画面')
    thumbnail = base64.b64decode(card.evaluate("c => c.toDataURL('image/png').split(',')[1]"))
    thumb_delta = difference(thumbnail, loc('#game-frame').screenshot())
    assert thumb_delta < 15, thumb_delta
    preview = card.evaluate('c=>[c.width,c.height]')
    assert 0 < preview[0] <= 192 and 0 < preview[1] <= 232, preview
    wanted = state(page)
    first = check_camera(page, brick, out, 'pause')
    main = loc('#game-frame').screenshot()
    loc('#pause-button').click()
    expect(loc('#pause-label')).to_have_text('暂停')
    advance(1, 2)
    future = state(page)
    loc('#timeline-seek').evaluate("(s,t)=>{s.value=t;s.dispatchEvent(new Event('input'))}", target['ms'])
    expect(loc('#timeline-image')).to_have_attribute('data-serial', str(target['serial']))
    expect(loc('#timeline-restore')).to_be_enabled()
    image = loc('#timeline-image')
    expect(image).to_have_attribute('data-ready','true',timeout=30000)
    expect(loc('#timeline-screen')).to_have_attribute('data-method','webgl')
    assert image.evaluate("el=>el.tagName==='DIV'")
    box = image.bounding_box()
    frozen = state(page)
    for node_id, (u,v) in zip(first['selected'],first['points']):
        page.mouse.click(box['x']+box['width']*u, box['y']+box['height']*v)
        expect(loc('.history-box')).to_have_attribute('data-node-id', node_id, timeout=15000)
        expect(loc('#history-fields')).to_contain_text('实例')
        expect(loc('.tree-item[aria-pressed=true]')).to_have_attribute('data-node-id', node_id)
    save(page, out, 'history-instances')
    loc('#tree-search').fill('3D 实例 1.1')
    loc('.tree-item[data-node-id="instance:1"]').click()
    expect(loc('#history-name')).to_have_text('3D 实例 1.1')
    edits = None if brick else check_history_edits(page, out)
    assert state(page)==frozen and frozen['steps']==future['steps'] and not old.is_detached()
    assert page.evaluate('candidates===0 && samples.every(s=>!s.image)')
    loc('#timeline-restore').click()
    page.wait_for_function(
        """() => !document.body.hasAttribute('data-replay') ||
          document.querySelector('#toast').textContent.includes('回溯失败')""",
        timeout=60000,
    )
    assert not loc('body[data-replay]').count(), loc('#toast').text_content()
    expect(loc('#pause-label')).to_have_text('继续')
    expect(loc('#frame-value')).to_have_text(str(target['frame']))
    assert state(page) == wanted
    assert old.is_detached()
    again = check_camera(page, brick, out, 'rewind')
    assert first['selected'] == again['selected'], (first, again)
    assert first['instances'] == again['instances']
    restored_delta = difference(main, loc('#game-frame').screenshot())
    assert restored_delta < 8, restored_delta
    # Resume straight out of the editor without closing the camera by hand.
    loc('#world-toggle').click()
    expect(loc('#world-overlay')).to_be_visible()
    loc('#world-nearer').click()
    page.keyboard.press('p')
    expect(loc('#pause-label')).to_have_text('暂停')
    expect(loc('#world-overlay')).to_be_hidden()
    advance(2, 2)
    continued = state(page)
    if brick:
        assert continued['time'] > wanted['time']
        assert continued['slots'] != future['slots']
        assert hashlib.sha256(game.read_bytes()).hexdigest() == digest
    else:
        assert continued['tick'] > wanted['tick']
    save(page, out, 'continued')
    return {
        'game': game.name if game else 'cubes.html',
        'gameSha256': digest,
        'target': target,
        'historyEdits': edits,
        'history': {'localModelLayer':True, 'previewSize':preview, 'previewVsPausedRGB':round(thumb_delta,3), 'imageSamples':0, 'candidateFramesBeforeRewind':0},
        'restoredState': wanted,
        'subsequentState': future,
        'continuedState': continued,
        'pause': first,
        'rewind': again,
        'restoredVsMainRGB': round(restored_delta, 3),
    }


def run_case(browser, args, mode):
    out = args.out
    if out and not args.game:
        out = out / mode
        out.mkdir(exist_ok=True)
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 940})
    page.set_default_timeout(16000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(args.html.resolve().as_uri())
    try:
        report = verify(page, args.game, out, mode == 'perspective')
        assert not errors, errors
    except Exception:
        save(page, out, 'failure')
        print('Page errors', errors, 'Message', page.locator('#toast').text_content())
        raise
    report.update(
        mode=mode,
        sha256=hashlib.sha256(args.html.read_bytes()).hexdigest(),
        chrome=browser.version,
        offline=True,
        pageErrors=errors,
    )
    print(json.dumps(report, ensure_ascii=False))
    if out:
        (out / 'verification.json').write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding='utf8'
        )
    page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument(
        '--game', type=Path, help='Optional original brick RV HTML in place of the embedded fixture'
    )
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        try:
            cases = ['game'] if args.game else ['orthographic', 'perspective']
            for mode in cases:
                run_case(browser, args, mode)
        finally:
            browser.close()

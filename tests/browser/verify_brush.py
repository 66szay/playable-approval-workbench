"""Check corner-based annotation shapes, legacy journals and exported JPEGs in offline Chrome."""
import argparse
import base64
import io
import json
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, read_export


def drag(page, layer, start, end, shift=False):
    box = layer.bounding_box()
    def xy(point):
        return (box['x'] + point[0]*box['width'], box['y'] + point[1]*box['height'])
    if shift:
        page.keyboard.down('Shift')
    page.mouse.move(*xy(start))
    page.mouse.down()
    page.mouse.move(*xy(end), steps=6)
    page.mouse.up()
    if shift:
        page.keyboard.up('Shift')


def pixel_near(image, uv, predicate):
    x, y = int(uv[0]*image.width), int(uv[1]*image.height)
    return any(predicate(image.getpixel((px,py))) for px in range(max(0,x-2),min(image.width,x+3))
               for py in range(max(0,y-2),min(image.height,y+3)))


def bitmap(url):
    return Image.open(io.BytesIO(base64.b64decode(url.split(',',1)[1]))).convert('RGB')


def test_brush(page, html):
    game = b'''<!doctype html><style>*{margin:0}canvas{width:100vw;height:100vh;display:block}</style>
        <canvas id="game" width="640" height="360"></canvas><script>
        const c=game.getContext('2d'); c.fillStyle='#303840'; c.fillRect(0,0,640,360);</script>'''
    page.goto(html.resolve().as_uri())
    page.locator('#file-input').set_input_files({'name':'brush-test.html','mimeType':'text/html','buffer':game})
    page.locator('#aspect-ratio').select_option('landscape')
    page.locator('#brush-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    layer, shape = page.locator('#brush-layer'), page.locator('#brush-shape')
    page.locator('#brush-width').select_option('8')
    page.locator('#brush-color').fill('#ff00ff')
    shape.select_option('circle')
    drag(page,layer,(.12,.12),(.40,.36))
    shape.select_option('rect')
    drag(page,layer,(.88,.42),(.61,.10))
    # Reverse drag with Shift, and a touch-friendly aspect lock with no modifier.
    drag(page,layer,(.34,.87),(.25,.72),shift=True)
    shape.select_option('circle')
    page.locator('#brush-equal').check()
    drag(page,layer,(.54,.58),(.62,.63))
    shape.select_option('freehand')
    expect(page.locator('#brush-proportions')).to_be_hidden()
    drag(page,layer,(.80,.66),(.92,.80))
    drag(page,layer,(.14,.88),(.22,.88))
    page.locator('#brush-undo').click()
    shape.select_option('rect')
    # A tap creates no shape. It must not replace or remove the previous stroke.
    drag(page,layer,(.04,.94),(.04,.94))
    page.locator('#brush-save').click()
    session = read_export(page)['sessions'][0]
    record = next(row for row in session['records'] if row.get('drawing'))
    drawing, shot = record['drawing'],record['screenshot']
    ellipse, rect, square, circle, pen = drawing['strokes']
    assert [s['shape'] for s in drawing['strokes']] == ['ellipse','rect','rect','ellipse','freehand']
    for stroke, corners in [(ellipse,[(.12,.12),(.40,.36)]),(rect,[(.88,.42),(.61,.10)])]:
        assert all(abs(a-b)<.007 for p,q in zip(stroke['points'],corners) for a,b in zip(p,q)), stroke
    width,height = drawing['viewport']['width'],drawing['viewport']['height']
    for stroke in [square,circle]:
        (x0,y0),(x1,y1) = stroke['points']
        assert abs(abs(x1-x0)*width - abs(y1-y0)*height) < 1
    assert len(pen['points']) > 2 and shot['scope'] == 'canvas-with-viewport-ink'
    magenta = lambda rgb: rgb[0]>150 and rgb[1]<110 and rgb[2]>150
    image = bitmap(shot['dataUrl'])
    for point in [(.26,.12),(.12,.24),(.61,.25),(.745,.42),(.86,.73)]:
        assert pixel_near(image,point,magenta), point
    assert not pixel_near(image,(.12,.12),magenta)

    # Reopen a saved pre-corner-format circle and new geometry via the history panel.
    archive=json.loads(json.dumps(session))
    note=next(row for row in archive['records'] if row.get('drawing'))
    del note['screenshot']
    note['drawing']['strokes'].append({'shape':'circle','points':[[.48,.23]],'radius':.065,
                                      'color':'#00ff00','width':.017})
    replay=page.context.new_page()
    replay.add_init_script("localStorage.setItem('playable-review.workspace.v1',"+
                           json.dumps(json.dumps({'version':1,'sessions':[archive]}))+")")
    replay.goto(html.resolve().as_uri())
    replay.locator('[data-pj=empty]').click()
    replay.get_by_text('查看画笔标记',exact=True).click()
    canvas=replay.locator('canvas.brush-preview')
    expect(canvas).to_be_visible()
    image=bitmap(canvas.evaluate("canvas=>canvas.toDataURL('image/png')"))
    legacy_edge=(.48+.065*min(image.width,image.height)/image.width,.23)
    green=lambda rgb: rgb[1]>150 and rgb[0]<90 and rgb[2]<90
    assert pixel_near(image,legacy_edge,green)
    assert not pixel_near(image,(.48,.23),green)
    assert pixel_near(image,(.26,.12),magenta) and pixel_near(image,(.61,.25),magenta)
    replay.close()
    page.locator('#aspect-ratio').select_option('custom')
    page.locator('#viewport-width').fill('3840')
    page.locator('#viewport-height').fill('2160')
    page.locator('#viewport-height').press('Enter')
    page.wait_for_function("""() => {
        const c=document.querySelector('#brush-layer'), box=c.getBoundingClientRect();
        return c.clientWidth===3840 && c.clientHeight===2160 &&
               Math.abs(c.width-box.width*devicePixelRatio)<=1 && c.width < 3840;
    }""")
    drag(page,layer,(.25,.30),(.30,.47))
    page.locator('#brush-save').click()
    saved=read_export(page)['sessions'][0]
    custom=[row['drawing'] for row in saved['records'] if row.get('drawing')][-1]
    assert custom['viewport']=={'width':3840,'height':2160}
    line=custom['strokes'][0]
    assert abs(line['width']*2160-8)<.01
    assert all(abs(v-k)<.004 for v,k in zip(line['points'][0],(.25,.30)))
    (x0,y0),(x1,y1)=line['points']
    assert abs(abs(x1-x0)*3840-abs(y1-y0)*2160)<1
    return {'cornerEllipse':True,'reverseRectangle':True,'shiftSquare':True,'aspectLockCircle':True,
            'freehand':True,'undoStroke':True,'tapIgnored':True,'exportedJpeg':True,'legacyHistory':True,
            'customViewport3840x2160':True}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--html',type=Path,default=WORKBENCH)
    args=parser.parse_args()
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome')
        context=browser.new_context(offline=True,viewport={'width':1440,'height':960})
        errors=[]
        context.on('weberror',lambda err:errors.append(str(err.error)))
        page=context.new_page()
        report=test_brush(page,args.html)
        assert not errors,errors
        print(json.dumps({**report,'offline':True,'browser':browser.version}))
        browser.close()

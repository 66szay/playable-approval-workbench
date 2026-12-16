"""Check undo routing between the drawing, editor history, sandbox and text inputs."""
import argparse
import hashlib
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, live_frame, read_export


def verify(page, html):
    page.goto(html.resolve().as_uri())
    fixture=b'<!doctype html><style>button{margin:50px;}</style><button id="a">A</button><button id="b">B</button>'
    page.locator('#file-input').set_input_files({'name':'undo-test.html','mimeType':'text/html','buffer':fixture})
    expect(page.locator('#file-name')).to_have_text('undo-test.html')
    frame=live_frame(page)
    def positions(a,b):
        actual=frame.evaluate("""()=>[document.querySelector('#a'),document.querySelector('#b')].map(el=>{
            const value=getComputedStyle(el).transform;
            return value==='none'?0:new DOMMatrix(value).m41;
        })""")
        assert actual==[a,b],actual
    def apply(x):
        page.locator('#transform-position-x').fill(str(x))
        page.locator('#apply-transform').click()
        expect(page.locator('#apply-transform')).to_be_enabled()
    page.locator('#tree-search').fill('button')
    page.locator('.tree-item').filter(has_text='button#a').click()
    apply(14)
    positions(14,0)
    page.locator('.tree-item').filter(has_text='button#b').click(modifiers=['Control'])
    expect(page.locator('#object-name')).to_have_text('已选 2 个对象')
    apply(5)
    positions(19,5)

    page.locator('#brush-button').click()
    layer=page.locator('#brush-layer')
    shape=page.locator('#brush-shape')
    shape.select_option('rect')
    page.locator('#brush-width').select_option('12')
    shape.focus()
    expect(layer).to_be_visible()
    box=layer.bounding_box()
    strokes=[(.16,.20),(.42,.43),(.70,.67)]
    def has_pixels(uv,on):
        layer.evaluate("""(canvas,[u,v,on])=>new Promise((resolve,reject)=>{
            const start=performance.now();
            function sample(){
                const ctx=canvas.getContext('2d'), x=Math.round(canvas.width*u),y=Math.round(canvas.height*v);
                const pixels=ctx.getImageData(x-2,y-2,5,5).data;
                const visible=pixels.some((value,index)=>index%4===3 && value>50);
                if(visible===on)resolve();else if(performance.now()-start>1500)reject(Error('Stroke pixels '+visible));
                else requestAnimationFrame(sample);
            }
            sample();
        })""",[*uv,on])
    for x,y in strokes:
        page.mouse.move(box['x']+x*box['width'],box['y']+y*box['height'])
        page.mouse.down()
        page.mouse.move(box['x']+(x+.1)*box['width'],box['y']+(y+.1)*box['height'],steps=3)
        page.mouse.up()
        has_pixels((x+.05,y),True)
    expect(shape).to_be_focused()
    undo=page.locator('#brush-undo')
    expect(undo).to_have_attribute('aria-keyshortcuts','Control+z Meta+z')
    for index,chord in [(2,'Control+z'),(1,'Control+z'),(0,'Meta+z')]:
        page.keyboard.press(chord)
        x,y=strokes[index]
        has_pixels((x+.05,y),False)
        if index:
            earlier=strokes[index-1]
            has_pixels((earlier[0]+.05,earlier[1]),True)
    expect(undo).to_be_disabled()
    page.keyboard.press('Control+z')
    positions(19,5)
    expect(page.locator('#transform-position-x')).to_have_value('5')
    expect(shape).to_be_focused()
    expect(page.locator('#undo-transform')).to_be_enabled()
    page.locator('#brush-button').click()
    expect(layer).to_be_hidden()
    # Closing the brush returns to selection. Switching tools must neither
    # discard the selected group nor consume its two undo records.
    select=page.locator('#pick-button')
    expect(select).to_have_attribute('aria-pressed','true')
    for key,tool in [('w','move'),('e','rotate'),('r','scale'),('q','hand'),('q','hand')]:
        page.keyboard.press(key)
        expect(page.locator('.transform-tools [aria-pressed=true]')).to_have_attribute('data-tool',tool)
        expect(page.locator('.tree-item[aria-pressed=true]')).to_have_count(2)
        positions(19,5)

    # A native text undo must leave both editor edits on the history stack.
    note=page.locator('#note-text')
    note.focus()
    note.press_sequentially('x')
    expect(note).to_have_value('x')
    page.keyboard.press('Control+z')
    expect(note).to_have_value('')
    positions(19,5)
    # Focus a non-editable element inside the paused iframe before sending the chord.
    frame.locator('#a').focus()
    expect(frame.locator('#a')).to_be_focused()
    page.keyboard.press('Control+z')
    undo_records=page.locator('#journal-rows .tag').filter(has_text='撤销')
    expect(undo_records).to_have_count(1)
    positions(14,0)
    expect(page.locator('#apply-transform')).to_be_enabled()
    page.locator('#clear-selection').focus()
    page.keyboard.press('Meta+z')
    expect(undo_records).to_have_count(2)
    positions(0,0)
    expect(page.locator('#undo-transform')).to_be_disabled()
    records=read_export(page)['sessions'][0]['records']
    edits=[r['id'] for r in records if r['kind']=='transform']
    assert [r['undoOf'] for r in records if r['kind']=='undo']==list(reversed(edits)) and len(edits)==2
    return {'repeatedBrushUndo':True,'metaBrushUndo':True,'shapeSelectKeptFocus':True,
            'emptyDrawingIsolated':True,'nativeTextUndo':True,'iframeGroupUndo':True,'hostSingleUndo':True,
            'brushReturnsToQ':True,'groupToolShortcuts':True}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--html',type=Path,default=WORKBENCH)
    args=parser.parse_args()
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome')
        page=browser.new_page(offline=True,viewport={'width':1440,'height':960})
        errors=[]
        page.on('pageerror',lambda err:errors.append(str(err)))
        report=verify(page,args.html)
        assert not errors,errors
        print(json.dumps({**report,'offline':True,'browser':browser.version,
                          'sha256':hashlib.sha256(args.html.read_bytes()).hexdigest()}))
        browser.close()

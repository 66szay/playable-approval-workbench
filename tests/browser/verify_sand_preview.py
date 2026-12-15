"""Check the original R7 playable through the offline workbench's normal controls."""
import argparse
import base64
import hashlib
import io
import json
import re
import tempfile
import time
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, live_frame


BUCKET = '#rack button[data-id="0"]'


def wait_dimensions(frame,condition,arg):
    # The workbench intentionally freezes requestAnimationFrame and timers in the game realm.
    deadline=time.monotonic()+6
    while time.monotonic()<deadline:
        if frame.evaluate(condition,arg):
            return
        time.sleep(.05)
    dims=frame.evaluate("""()=>[innerWidth,innerHeight,...['game','view'].map(id=>{
        const el=document.getElementById(id);return [el.offsetWidth,el.offsetHeight,el.width,el.height]})]""")
    raise AssertionError(f'Expected dimensions {arg}, actual {dims}')


def pixels(frame):
    data = frame.locator('#view').evaluate("el => el.toDataURL('image/png').split(',')[1]")
    return Image.open(io.BytesIO(base64.b64decode(data))).convert('RGB')


def bucket_area(frame):
    return frame.locator(BUCKET).evaluate("""el => {
        const c=document.querySelector('#view'), v=c.getBoundingClientRect(), b=el.getBoundingClientRect();
        return {x:b.x-v.x,y:b.y-v.y,w:b.width,h:b.height,sx:c.width/v.width,sy:c.height/v.height};
    }""")


def rect(area, core=False):
    x,y,w,h,sx,sy=(area[key] for key in ('x','y','w','h','sx','sy'))
    # Sample the body inside the painted pail, excluding the transparent button margin.
    if core:
        x,y,w,h=x+w*.31,y+h*.47,w*.38,h*.26
    return tuple(round(value) for value in (x*sx,y*sy,(x+w)*sx,(y+h)*sy))


def delta(first, second, box, offset=0):
    translated=tuple(n+offset if i%2==0 else n for i,n in enumerate(box))
    diff=ImageChops.difference(first.crop(box), second.crop(translated))
    red,green,blue=diff.split()
    unchanged=ImageChops.lighter(ImageChops.lighter(red,green),blue).histogram()[0]
    return {'changedPixels':diff.width*diff.height-unchanged,
            'meanRgbDelta':round(sum(ImageStat.Stat(diff).mean)/3,3)}


def arm_pick(page):
    pick=page.locator('#pick-button')
    if pick.get_attribute('aria-pressed') != 'true':
        pick.click()


def pick_bucket(page, frame):
    arm_pick(page)
    frame.locator(BUCKET).click()
    expect(page.locator('#apply-transform')).to_be_enabled()
    expect(page.locator('#selection-box')).to_be_visible()
    return page.locator('#object-name').inner_text()


def open_game(page, file):
    page.locator('#file-input').set_input_files(file)
    expect(page.locator('#file-name')).to_have_text(file.name)
    frame=live_frame(page)
    frame.wait_for_selector('#game[data-ready=true]', timeout=60000)
    expect(frame.locator('#rack button')).to_have_count(18)
    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('继续')
    return frame


def move_bucket(page, frame):
    edit=page.locator('#transform-position-x')
    start=float(edit.input_value())
    before=bucket_area(frame)
    original=pixels(frame)
    edit.fill(str(start+18))
    page.locator('#apply-transform').click()
    expect(page.locator('#undo-transform')).to_be_enabled()
    after=bucket_area(frame)
    result=pixels(frame)
    dx=after['x']-before['x']
    return start,before,original,{
        'hitAreaDeltaCssPx':round(dx,3),'paintedAreaChange':delta(original,result,rect(before)),
        'coreSameLocation':delta(original,result,rect(before,True)),
        'coreTranslated':delta(original,result,rect(before,True),round(dx*before['sx'])),
    }


def check_orientation(page,frame,mode,out,baseline):
    page.locator('#aspect-ratio').select_option(mode)
    wait_dimensions(frame,"""wide=>{
        const g=document.querySelector('#game'), c=document.querySelector('#view');
        return (g.offsetWidth>g.offsetHeight)===wide && (c.width>c.height)===wide;
    }""",mode=='landscape')
    name=pick_bucket(page,frame)
    start,before,original,motion=move_bucket(page,frame)
    report={'selection':name,**motion}
    if baseline:
        page.locator('#undo-transform').click()
        expect(page.locator('#apply-transform')).to_be_enabled()
        return report
    assert '沙桶' in name, name
    assert abs(motion['hitAreaDeltaCssPx']-18)<.65,motion
    assert motion['paintedAreaChange']['changedPixels']>60,motion
    unchanged=motion['coreSameLocation']['meanRgbDelta']
    translated=motion['coreTranslated']['meanRgbDelta']
    assert unchanged>2 and translated<unchanged*.65, motion
    if out and mode=='portrait':
        page.screenshot(path=out/'R7-沙桶变换与选框.png')
    page.keyboard.press('Control+z')
    expect(page.locator('#undo-transform')).to_be_disabled()
    assert abs(float(page.locator('#transform-position-x').input_value())-start)<.01
    assert abs(bucket_area(frame)['x']-before['x'])<.65
    report['undoPixels']=delta(original,pixels(frame),rect(before))
    assert report['undoPixels']['meanRgbDelta']<1.5,report
    page.locator('.tree-row.primary-selection .tree-visibility').click()
    expect(page.locator('#undo-transform')).to_be_enabled()
    expect(page.locator('#selection-box')).to_be_hidden()
    hidden=delta(original,pixels(frame),rect(before))
    assert hidden['changedPixels']>60 and hidden['meanRgbDelta']>2,hidden
    p=frame.locator('#view').evaluate("""(el,b)=>{
      const r=el.getBoundingClientRect();return [r.left+b.x+b.w/2,r.top+b.y+b.h/2]
    }""",before)
    assert not frame.evaluate("""xy=>document.elementFromPoint(...xy)?.closest('#rack button')?.dataset.id==='0'""",p)
    page.keyboard.press('Control+z')
    expect(page.locator('#undo-transform')).to_be_disabled()
    expect(page.locator('#selection-box')).to_be_visible()
    expect(frame.locator(BUCKET)).to_be_visible()
    restored=delta(original,pixels(frame),rect(before))
    assert restored['meanRgbDelta']<1.5,restored
    report.update(hiddenPixels=hidden,restoredPixels=restored)
    # Pick painted surfaces away from the DOM logo, buttons, handles and rack.
    view=frame.locator('#view')
    report['pickedSurfaces']=[]
    for label,dx,dy in [('沙画区域',426,565),('输送机',390,1110)]:
        w,h=(1650,1060) if mode=='landscape' else (852,1846)
        if mode=='landscape':
            dy-=157
        arm_pick(page)
        box=view.bounding_box()
        page.mouse.click(box['x']+box['width']*dx/w,box['y']+box['height']*dy/h)
        expect(page.locator('#object-name')).to_contain_text(label)
        expect(page.locator('#selection-box')).to_be_visible()
        report['pickedSurfaces'].append(page.locator('#object-name').inner_text())
    assert frame.locator('#game').get_attribute('data-active')=='0'
    return report


def check_custom(page, frame):
    page.locator('#aspect-ratio').select_option('custom')
    page.locator('#viewport-width').fill('1080')
    page.locator('#viewport-height').fill('1920')
    page.locator('#viewport-height').press('Enter')
    wait_dimensions(frame,'wh=>innerWidth===wh[0] && innerHeight===wh[1]',[1080,1920])
    display=page.locator('#game-frame').bounding_box()
    scale=display['width']/1080
    assert 0<scale<1 and abs(display['height']-1920*scale)<.8,display

    def screen_rect():
        raw=frame.locator(BUCKET).evaluate('el=>el.getBoundingClientRect().toJSON()')
        return {key:raw[key]*scale+(display[key] if key in ('x','y') else 0)
                for key in ('x','y','width','height')}

    def check_outline():
        expected=screen_rect()
        page.wait_for_function("""shape=>{
           const b=document.querySelector('#selection-box').getBoundingClientRect();
           return Object.keys(shape).every(k=>Math.abs(b[k]-shape[k])<2);
        }""",arg=expected,timeout=5000)
        bounds=page.locator('#selection-box').bounding_box()
        return round(max(abs(bounds[key]-expected[key]) for key in expected),3)

    arm_pick(page)
    rect_on_screen=screen_rect()
    page.mouse.click(rect_on_screen['x']+rect_on_screen['width']/2,rect_on_screen['y']+rect_on_screen['height']/2)
    expect(page.locator('#object-name')).to_contain_text('沙桶 1排1列')
    error_before=check_outline()
    _,before,original,motion=move_bucket(page,frame)
    assert abs(motion['hitAreaDeltaCssPx']-18)<.65 and motion['paintedAreaChange']['changedPixels']>60,motion
    error_after=check_outline()
    page.keyboard.press('Control+z')
    expect(page.locator('#undo-transform')).to_be_disabled()
    assert abs(bucket_area(frame)['x']-before['x'])<.65
    error_restored=check_outline()
    restored=delta(original,pixels(frame),rect(before))
    assert restored['meanRgbDelta']<1.5,restored
    return {'logicalSize':[1080,1920],'previewScale':scale,'motion':motion,
            'maxOutlineErrorCssPx':max(error_before,error_after,error_restored),'undoPixels':restored}


def check_export(page):
    page.locator('[data-work=materials]').click()
    expect(page.locator('#material-status')).to_contain_text('项目材质',timeout=15000)
    groups=page.locator('#material-group option').all_text_contents()
    assert len(groups)>=2,groups
    with tempfile.TemporaryDirectory() as directory:
        with page.expect_download() as pending:
            page.locator('#export-game').click()
        download=pending.value
        exported=Path(directory)/'exported.html'
        download.save_as(exported)
        source=exported.read_text(encoding='utf-8-sig')
        assert '__sandLayers' not in source and 'reviewSandLayers' not in source, 'Preview adapter leaked into export'
        independent=page.context.new_page()
        try:
            independent.goto(exported.as_uri())
            independent.wait_for_selector('#game[data-ready=true]',timeout=60000)
            game=independent.locator('#game')
            slot=game.get_attribute('data-recommended')
            independent.locator(f'#rack button[data-id="{slot}"]').click()
            expect(game).to_have_attribute('data-tap-count',re.compile(r'[1-9]\d*'))
            assert independent.evaluate("parent===window && !document.querySelector('#game-frame')")
        finally:
            independent.close()
    return groups


def run(page,game,out,baseline):
    frame=open_game(page,game)
    # Typed search examines the workbench's current in-memory tree; no manual refresh.
    search=page.locator('#tree-search')
    search.fill('沙桶')
    labels=page.locator('.tree-item').filter(has_text='沙桶')
    if not baseline:
        expect(labels).to_have_count(18,timeout=10000)
    count=labels.count()
    search.fill('')
    info={'adapter':page.locator('#adapter-label').inner_text(),'semanticBucketRows':count,
          'gameSha256':hashlib.sha256(game.read_bytes()).hexdigest()}
    for mode in ['portrait','landscape']:
        info[mode]=check_orientation(page,frame,mode,out,baseline)
    if not baseline:
        info['custom']=check_custom(page,frame)
        info['materialGroups']=check_export(page)
        info['standaloneExportPlayable']=True
        info['exportFreeOfPreviewAdapter']=True
    return info


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--html',type=Path,default=WORKBENCH)
    parser.add_argument('--game',type=Path,required=True)
    parser.add_argument('--out',type=Path,help='Optional directory for the report and screenshot')
    parser.add_argument('--baseline',action='store_true',help='Measure the v1.1.0 failure without requiring the new behavior')
    args=parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as sw:
        browser=sw.chromium.launch(channel='chrome',args=['--enable-unsafe-swiftshader'])
        context=browser.new_context(offline=True,viewport={'width':1440,'height':960})
        errors=[]
        context.on('weberror',lambda event:errors.append(str(event.error)))
        page=context.new_page()
        try:
            page.goto(args.html.resolve().as_uri(),wait_until='domcontentloaded')
            result=run(page,args.game.resolve(),args.out,args.baseline)
            assert not errors,errors
            result.update(offline=True,browser=browser.version,pageErrors=errors,
                          workbenchSha256=hashlib.sha256(args.html.read_bytes()).hexdigest())
            data=json.dumps(result,indent=2,ensure_ascii=False)
            print(data)
            if args.out:
                name='R7-v1.1.0-baseline.json' if args.baseline else 'R7-preview-verification.json'
                (args.out/name).write_text(data+'\n',encoding='utf8')
        finally:
            browser.close()

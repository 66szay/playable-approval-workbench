"""Exercise multi-selection in the packaged offline workbench."""
import argparse
import hashlib
import json
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, drag_axis, live_frame, read_export


def import_html(page, name, content):
    page.locator('#file-input').set_input_files({'name': name, 'mimeType': 'text/html', 'buffer': content.encode()})
    expect(page.locator('#file-name')).to_have_text(name)
    return live_frame(page)


def verify(page):
    html = '''<!doctype html><style>button{position:absolute;top:40%;width:40px;height:50px}
        #a{left:15%;transform:translateX(7px)}#b{left:45%;transform:translateX(20px) scaleX(2)}#c{left:75%}</style>
        <button id=a>A</button><button id=b>B</button><button id=c>C</button>
        <div id=family style="position:absolute;left:30%;top:64%;width:100px;height:55px"><span id=child>Child</span></div>'''
    frame=import_html(page,'selection.html',html)
    def item(letter):
        return page.locator('.tree-item').filter(has_text='button#'+letter)
    def selected(count):
        expect(page.locator('.tree-item[aria-pressed=true]')).to_have_count(count)
    page.locator('#tree-search').fill('button')
    item('a').click()
    item('c').click(modifiers=['Shift'])
    selected(3)
    item('b').click(modifiers=['Control'])
    selected(2)
    item('a').click()
    selected(1)
    page.locator('#multi-select').click()
    page.locator('#pick-button').click()
    expect(page.locator('#pick-button')).to_have_attribute('aria-pressed','true')
    frame.locator('#b').click()
    selected(2)
    expect(page.locator('#object-name')).to_have_text('已选 2 个对象')
    expect(page.locator('#object-path')).to_contain_text('#b')
    page.locator('#multi-select').click()
    # Q is a tool, not a switch. Selecting it again keeps the current group.
    page.locator('#pick-button').click()
    expect(page.locator('#pick-button')).to_have_attribute('aria-pressed','true')
    selected(2)
    page.locator('button[data-tool=move]').click()
    expect(page.locator('button[data-tool=move]')).to_have_attribute('aria-pressed','true')
    expect(page.locator('.selection-peer')).to_have_count(1)
    expect(page.locator('#selection-box')).to_be_visible()
    def check(expected):
        frame.wait_for_function("""expected=>[a,b].every((el,i)=>{
            const m=new DOMMatrix(getComputedStyle(el).transform);
            return Math.abs(m.m41-expected[i][0])<1e-5 && Math.abs(m.a-expected[i][1])<1e-5})""",arg=expected,timeout=6000)
    page.locator('#transform-position-x').fill('30')
    page.locator('#transform-scale-x').fill('4')
    page.locator('#apply-transform').click()
    check([[17,2],[30,4]])
    expect(page.locator('#apply-transform')).to_be_enabled()
    item('c').click()
    page.locator('#undo-transform').click()
    check([[7,1],[20,2]])
    selected(2)
    page.locator('#note-text').fill('two objects')
    page.locator('#add-note').click()
    drag_axis(page,'move','x',18,0)
    frame.wait_for_function("new DOMMatrix(getComputedStyle(a).transform).m41>10")
    assert frame.evaluate("Math.abs(new DOMMatrix(getComputedStyle(b).transform).m41-new DOMMatrix(getComputedStyle(a).transform).m41-13)<1e-5")
    page.locator('#undo-transform').click()
    check([[7,1],[20,2]])
    report=read_export(page)['sessions'][0]['records']
    edits=[r for r in report if r['kind']=='transform']
    assert len(edits)==2 and all(len(r['changes'])==2 for r in edits)
    assert {t['name'] for t in next(r['targets'] for r in report if r['kind']=='annotation')}=={'button#a','button#b'}
    page.set_viewport_size({'width':1320,'height':760})
    expect(page.locator('.selection-peer')).to_have_count(1)
    expect(page.locator('#selection-box')).to_be_visible()
    page.locator('#tree-search').fill('family')
    page.locator('.tree-item').filter(has_text='div#family').click()
    page.locator('.tree-item').filter(has_text='span#child').click(modifiers=['Control'])
    selected(2)
    start=frame.locator('#child').bounding_box()['x']
    drag_axis(page,'move','x',16,0)
    frame.wait_for_function("new DOMMatrix(getComputedStyle(family).transform).m41>5")
    expect(page.locator('#apply-transform')).to_be_enabled()
    delta=frame.evaluate("new DOMMatrix(getComputedStyle(family).transform).m41")
    assert abs(frame.locator('#child').bounding_box()['x']-start-delta)<.05
    assert frame.evaluate("getComputedStyle(child).transform")=='none'
    page.locator('#undo-transform').click()
    frame.wait_for_function("getComputedStyle(family).transform==='none'")
    page.locator('#tree-search').fill('button')
    item('a').click()
    item('b').click(modifiers=['Control'])
    frame.evaluate("b.remove()")
    page.locator('#refresh-tree').click()
    selected(1)
    expect(page.locator('#object-name')).to_have_text('button#a')
    page.locator('#clear-selection').click()
    selected(0)
    expect(page.locator('#inspect-empty')).to_be_visible()
    item('a').click()
    import_html(page,'next.html','<button id=next>next</button>')
    selected(0)
    expect(page.locator('#inspect-empty')).to_be_visible()

    # One adapter rejects a secondary write. The first write must roll back without an undo entry.
    failure='''<canvas></canvas><script>
      const nodes=['one','two'].map(id=>({id,name:id,path:id,position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]}));
      window.playableReviewScene={nodes:()=>nodes, inspect:id=>nodes.find(n=>n.id===id),pick:()=>null,
        transform(id,patch){if(id==='two'&&patch.position[0]!==0)throw Error('locked');
        Object.assign(this.inspect(id),patch)}};
      </script>'''
    frame=import_html(page,'locked.html',failure)
    expect(page.locator('#adapter-label')).to_have_text('custom')
    page.locator('.tree-item').filter(has_text='one').click()
    page.locator('.tree-item').filter(has_text='two').click(modifiers=['Control'])
    expect(page.locator('#apply-transform')).to_be_enabled()
    page.locator('#transform-position-x').fill('6')
    page.locator('#apply-transform').click()
    expect(page.locator('#toast')).to_contain_text('locked')
    assert frame.evaluate('playableReviewScene.nodes().map(n=>n.position[0])')==[0,0]
    expect(page.locator('#undo-transform')).to_be_disabled()
    return {'rangeAndToggle':True,'treeAndViewport':True,'inspectorsAndBounds':True,'groupTransformAndUndo':True,
            'gizmoAndUndo':True,'nestedGizmoSingleWorldMove':True,'annotationTargets':2,
            'removedObjectAndSessionReset':True,'partialFailureRollback':True}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--html',type=Path,default=WORKBENCH)
    parser.add_argument('--out',type=Path)
    args=parser.parse_args()
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome')
        page=browser.new_page(viewport={'width':1440,'height':960},offline=True)
        errors=[]
        page.on('pageerror',lambda err:errors.append(str(err)))
        page.goto(args.html.resolve().as_uri())
        result=verify(page)
        assert not errors,errors
        result.update(browser=browser.version,offline=True,sha256=hashlib.sha256(args.html.read_bytes()).hexdigest())
        data=json.dumps(result,indent=2,ensure_ascii=False)
        if args.out:
            args.out.parent.mkdir(parents=True,exist_ok=True)
            args.out.write_text(data,encoding='utf8')
        print(data)
        browser.close()

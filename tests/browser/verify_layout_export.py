"""Verify persistent HTML scene edits, restart, reimport and export in offline Chrome."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, drag_axis, live_frame


DOM = """<!doctype html><html><head><meta charset="utf-8"></head>
<body data-review-name="游戏场景"><div id="stage" data-node-name="操作区">
<button data-review-id="cta:1" data-review-name="领取奖励"
 style="display:flex;transform:translateX(5px)">领取</button></div>
<script>
const fields=[{path:'test.n',type:'integer',label:'单次奖励',group:'奖励',default:2}];
const amount=window.__PC_PARAMS__?.values?.['test.n']??2;
window.__PARAMS_BRIDGE__?.({version:2,descriptors:fields,values:{'test.n':amount}});
const action=document.querySelector('button');
action.onclick=()=>action.textContent=amount;
setTimeout(()=>stage.insertAdjacentHTML('beforeend','<aside data-review-name="晚到节点">额外说明</aside>'),40);
</script></body></html>"""

CUSTOM = """<!doctype html><meta charset="utf-8">
<button style="position:absolute;top:130px;left:55px">物件</button>
<script>
const item=document.querySelector('button');
const node={id:'hero',name:'蓝色杯子',path:'场景/蓝色杯子',position:[5,0,0],scale:[1,1,1],
            rotation:[0,0,0],localVisible:true};
window.changes=0;
if (NATIVE) Object.assign(node,window.__PC_LAYOUT__?.nodes?.hero);
function paint(){
  item.hidden=!node.localVisible;
  item.style.transform='translateX('+node.position[0]+'px) scale('+node.scale[0]+')';
}
paint();
setTimeout(()=>window.playableReviewScene={
  layoutApplied:NATIVE,nodes:()=>[node],pick:()=>node.id,
  inspect(id){const rect=item.getBoundingClientRect();return id===node.id?
    {...node,bounds:{x:rect.x,y:rect.y,w:rect.width,h:rect.height}}:null;},
  transform(id,patch){window.changes++;Object.assign(node,patch)},
  setVisible(id,visible){node.localVisible=visible},redraw:paint
},40);
</script>"""


def verify(page, directory):
    page.locator('[data-pj=empty]').click()
    def load(name, source):
        page.locator('[data-work=review]').click()
        page.locator('#file-input').set_input_files(
            {'name': name, 'mimeType': 'text/html', 'buffer': source.encode()})
        expect(page.locator('#file-name')).to_have_text(name)
        return live_frame(page)

    def save(name):
        with page.expect_download() as download:
            page.locator('#export-game').click()
        path = directory/name
        download.value.save_as(path)
        return path

    def reopen(path):
        html = path.read_text(encoding='utf8')
        assert html.count('id="review-layout-values"') == 1
        assert html.count('id="review-layout-loader"') == 1
        assert 'playable-review-v1' not in html
        standalone = page.context.new_page()
        standalone.goto(path.as_uri())
        return standalone

    def select(label):
        page.locator('.tree-item').filter(has_text=label).click()
        expect(page.locator('#object-name')).to_have_text(label)

    def eye(label, hide):
        button = page.locator('.tree-row').filter(has_text=label).locator('.tree-visibility')
        button.click()
        expect(button).to_have_attribute('data-visibility', 'hidden' if hide else 'shown')

    def edit(x, scale=None):
        page.locator('#transform-position-x').fill(str(x))
        if scale is not None:
            page.locator('#transform-scale-x').fill(str(scale))
        page.locator('#apply-transform').click()
        expect(page.locator('#transform-status')).to_contain_text('已应用')

    def position(test, x, scale=1):
        test.wait_for_function("""([x,s])=>{
            const el=document.querySelector('button');
            const m=new DOMMatrix(el.style.transform || getComputedStyle(el).transform);
            return Math.abs(m.m41-x)<.001 && Math.abs(m.m11-s)<.001;
        }""", arg=[x, scale])

    frame = load('dom.html', DOM)
    select('领取奖励')
    expect(page.locator('#object-path')).to_have_text('游戏场景/操作区/领取奖励')
    expect(page.locator('.tree-item').filter(has_text='晚到节点')).to_be_visible()
    edit(30)
    position(frame, 30)
    page.locator('#undo-transform').click()
    position(frame, 5)
    assert save('undo.html').read_text(encoding='utf8') == DOM
    edit(42, 1.6)
    edit(53)
    page.locator('#undo-transform').click()
    position(frame, 42, 1.6)
    eye('领取奖励', True)
    eye('晚到节点', True)
    page.locator('[data-work=params]').click()
    field = page.locator('[data-path="test.n"] input[type=number]')
    field.fill('8')
    field.press('Tab')
    expect(page.frame_locator('#game-frame').locator('#review-layout-loader')).to_have_count(1)
    expect(field).to_have_value('8')
    frame = live_frame(page)
    position(frame, 42, 1.6)
    for tag in ('button', 'aside'):
        expect(frame.locator(tag)).to_have_count(1)
        expect(frame.locator(tag)).to_be_hidden()
    package = page.evaluate("""async()=>{
      let result;
      await window.exportPlayableSource(({html,originalHTML,name,params})=>{
        result={saved:html.includes('review-layout-loader'),originalHTML,name,
                path:params.descriptors[0].path,value:params.values['test.n']};
      });
      return result;
    }""")
    assert package == dict(saved=True, originalHTML=DOM, name='dom.html', path='test.n', value=8), package
    saved = save('dom-export.html')
    standalone = reopen(saved)
    position(standalone, 42, 1.6)
    expect(standalone.locator('aside')).to_have_count(1)
    expect(standalone.locator('aside')).to_be_hidden()
    expect(standalone.locator('button')).to_be_hidden()
    standalone.close()
    frame = load('dom-second.html', saved.read_text(encoding='utf8'))
    eye('领取奖励', False)
    expect(frame.locator('button')).to_have_css('display', 'flex')
    select('领取奖励')
    edit(68)
    standalone = reopen(save('dom-final.html'))
    position(standalone, 68, 1.6)
    standalone.locator('button').click()
    expect(standalone.locator('button')).to_have_text('8')
    expect(standalone.locator('aside')).to_be_hidden()
    standalone.close()

    for native in (True, False):
        frame = load(f'custom-{native}.html', CUSTOM.replace('NATIVE', str(native).lower()))
        select('蓝色杯子')
        edit(37, 1.4)
        page.locator('button[data-tool=move]').click()
        drag_axis(page, 'move', 'x', 12, 0)
        expect(page.locator('#apply-transform')).to_be_enabled()
        assert frame.evaluate("node.position[0]") > 40
        page.locator('#undo-transform').click()
        position(frame, 37, 1.4)
        eye('蓝色杯子', True)
        saved = save(f'custom-{native}-export.html')
        standalone = reopen(saved)
        standalone.wait_for_function('window.playableReviewScene && !node.localVisible')
        position(standalone, 37, 1.4)
        assert standalone.evaluate('window.changes') == int(not native)
        standalone.close()
        frame = load(f'custom-{native}-second.html', saved.read_text(encoding='utf8'))
        frame.wait_for_function('window.playableReviewScene && !node.localVisible')
        eye('蓝色杯子', False)
        select('蓝色杯子')
        edit(20)
        standalone = reopen(save(f'custom-{native}-final.html'))
        position(standalone, 20, 1.4)
        expect(standalone.locator('button')).to_be_visible()
        standalone.close()
    return dict(domLabels=True, undo=True, lateDOM=True, parameterRestart=True,
                originalInlineStyleRestored=True, packageSnapshot=True, customHandle=True,
                nativeAndLegacyScenes=True, secondExport=True)


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument('--out', type=Path)
    args=parser.parse_args()
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome')
        context=browser.new_context(offline=True, viewport={'width':1440,'height':960})
        errors=[]
        context.on('page', lambda p:p.on('pageerror',lambda err:errors.append(str(err))))
        page=context.new_page()
        page.set_default_timeout(8000)
        page.goto(args.html.resolve().as_uri())
        report=verify(page,Path(tmp))
        assert not errors,errors
        report.update(offline=True,browser=browser.version,sha256=sha256(args.html.read_bytes()).hexdigest())
        data=json.dumps(report,indent=2,ensure_ascii=False)
        print(data)
        if args.out:
            args.out.parent.mkdir(parents=True,exist_ok=True)
            args.out.write_text(data,encoding='utf8')
        browser.close()

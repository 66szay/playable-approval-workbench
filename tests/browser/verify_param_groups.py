"""Offline full and Lite tests for grouping, search, modified filters and defaults."""
import argparse
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


DEMO = """<!doctype html><meta charset=utf-8><output id=balance></output><script>
const descriptors = [
  {path:'game.coins',label:'初始金币',group:'开局',groupOrder:1,type:'integer',default:4,
   options:{min:0,max:20,step:1},description:'钱包的初始金额'},
  {path:'hint.enabled',label:'提示开关',group:'引导',groupOrder:4,type:'boolean',default:true},
  {path:'reward.note',label:'奖励文案',group:'奖励',groupOrder:2,type:'string',default:'完成'},
  {path:'fx.scale',label:'特效比例',group:'动画',groupOrder:3,type:'percent',default:.35},
  {path:'hidden.foo',label:'隐藏项',group:'内部',type:'integer',default:0,hidden:true}
];
const values = Object.fromEntries(descriptors.map(f=>[f.path,f.default]));
function publish(){
  balance.textContent = values['game.coins'];
  window.__PARAMS_BRIDGE__({version:2,descriptors,values});
}
window.playableReviewParams = {apply(changes){Object.assign(values, changes);publish()}};
publish();
</script>"""


def verify(page, path):
    page.goto(path.resolve().as_uri())
    page.locator('[data-pj=empty]').click()
    page.locator('[data-work=params]').click()
    page.locator('#file-input').set_input_files({'name':'test.html','mimeType':'text/html','buffer':DEMO.encode()})
    expect(page.locator('.param-group summary span')).to_have_text(['开局','奖励','动画','引导'])
    expect(page.locator('.param-group[open]')).to_have_count(0)
    page.locator('#params-toggle').click()
    expect(page.locator('.param-item:visible')).to_have_count(4)
    search = page.locator('#params-search')
    search.fill('开局 钱包')
    expect(page.locator('.param-item')).to_have_count(1)
    expect(page.locator('.param-label')).to_have_text('初始金币')
    page.locator('.param-control [type=range]').press('Home')
    expect(page.frame_locator('#game-frame').locator('#balance')).to_have_text('0')
    expect(page.locator('#params-modified')).to_have_text('已修改 1')
    search.fill('GAME.COINS')
    expect(page.locator('.param-item [type=number]')).to_have_value('0')
    expect(page.locator('.param-change-badge')).to_have_text('已修改 1')
    search.fill('')
    page.locator('#params-group').select_option('动画')
    expect(page.locator('.param-item [type=number]')).to_have_value('35')
    page.locator('#params-group').select_option('')
    page.locator('#params-modified').click()
    expect(page.locator('.param-item')).to_have_count(1)
    page.locator('.param-default').click()
    expect(page.locator('.param-item')).to_have_count(0)
    page.locator('#params-fields button').click()
    expect(page.locator('.param-item')).to_have_count(4)
    expect(page.frame_locator('#game-frame').locator('#balance')).to_have_text('4')
    applied=page.evaluate("""()=>reviewParamProfiles.apply({name:'开关',values:{
      'hint.enabled':false,'reward.note':'','hidden.foo':7,'unrelated':8}})""")
    assert applied == {'applied':2,'skipped':2},applied
    with page.expect_download() as dl:
        page.locator('#params-export').click()
    values=json.loads(dl.value.path().read_text(encoding='utf8'))['values']
    assert values == {'game.coins':4,'hint.enabled':False,'reward.note':'','fx.scale':.35},values
    changed=page.evaluate("""async()=>{
      let profile;
      await window.exportPlayableSource(({params})=>{profile=reviewParamProfiles.create(params,'仅修改',true)});
      return profile;
    }""")
    assert changed['values']=={'hint.enabled':False,'reward.note':''},changed
    page.locator('#params-defaults').click()
    expect(page.locator('#params-modified')).to_have_text('已修改 0')
    for width in [320,390,1024,1440]:
        page.set_viewport_size({'width':width,'height':900})
        assert page.locator('#params-pane').evaluate('e=>e.scrollWidth<=e.clientWidth+1'),width


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('html',type=Path,nargs='+')
    args=parser.parse_args()
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome')
        for path in args.html:
            errors=[]
            page=browser.new_page(offline=True,viewport={'width':1440,'height':960})
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.set_default_timeout(8000)
            verify(page,path)
            assert not errors,errors
            print('PASS',path)
            page.close()
        browser.close()

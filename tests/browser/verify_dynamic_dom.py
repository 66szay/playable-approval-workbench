"""Exercise asynchronous DOM hierarchy updates and a late custom scene adapter in offline Chrome."""
import argparse
import hashlib
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, live_frame


FIXTURE = '''<!doctype html><meta charset="utf-8">
<button id="insert">Insert</button><button id="remove">Remove</button>
<button id="count">Count</button><button id="custom">Install scene</button><button id="churn">Change DOM</button>
<output id="counter">0</output><main id="mount"></main>
<script>
const host=document.querySelector('#mount'), counter=document.querySelector('#counter');
function runTicks(finish, change) {
    let n=0;
    const timer=setInterval(()=>{
        change(++n);
        if(n===16) {
            clearInterval(timer);
            setTimeout(()=>counter.textContent=finish,350);
        }
    },50);
}
document.querySelector('#insert').onclick=()=>setTimeout(()=>{
    const primary=document.createElement('button'), receipt=document.createElement('article');
    primary.className='action'; primary.setAttribute('aria-label','Deliver parcel');
    primary.dataset.id='delivery-42'; primary.textContent='Deliver';
    receipt.dataset.id='receipt-17'; host.append(primary,receipt);
},80);
document.querySelector('#remove').onclick=()=>setTimeout(()=>host.replaceChildren(),80);
document.querySelector('#count').onclick=()=>runTicks('Counted',n=>{
    if(n%2) counter.firstChild.data=String(n); else counter.textContent=String(n);
});
document.querySelector('#custom').onclick=()=>setTimeout(()=>{
    host.append(document.createElement('aside'));
    const node={id:'virtual',name:'Scene actor',path:'level/actor',position:[0,0,0],
                rotation:[0,0,0],scale:[1,1,1],visible:true,kind:'node'};
    window.playableReviewScene={
        nodes:()=>[node],inspect:id=>id===node.id?node:null,pick:()=>node.id,
        transform:(id,patch)=>{if(id===node.id) Object.assign(node,patch);}
    };
},50);
document.querySelector('#churn').onclick=()=>runTicks('Changed DOM',n=>{
    const el=document.createElement('aside');
    el.dataset.id='background-'+n; host.replaceChildren(el);
});
</script>'''


def watch_tree(page):
    """Count list replacements while preserving the identity of an existing row."""
    return page.locator('#tree-list').evaluate_handle("""list=>{
        const row=list.querySelector('.tree-item'), check={row,rebuilds:0};
        check.observer=new MutationObserver(records=>{check.rebuilds+=records.length});
        check.observer.observe(list,{childList:true});
        return check;
    }""")


def assert_tree_unchanged(watch):
    result=watch.evaluate("""check=>{
        const rebuilds=check.rebuilds+check.observer.takeRecords().length;
        check.observer.disconnect();
        return {connected:check.row.isConnected,rebuilds};
    }""")
    watch.dispose()
    assert result=={'connected':True,'rebuilds':0},result


def verify(page, html):
    page.goto(html.resolve().as_uri())
    page.locator('#file-input').set_input_files({'name':'dynamic.html','mimeType':'text/html','buffer':FIXTURE.encode()})
    expect(page.locator('#file-name')).to_have_text('dynamic.html')
    expect(page.locator('#adapter-label')).to_have_text('dom')
    frame=live_frame(page)
    rows=page.locator('.tree-item')
    action=rows.filter(has_text='Deliver parcel')
    receipt=rows.filter(has_text='receipt-17')
    expect(rows.filter(has_text='main#mount')).to_be_visible()
    expect(action).to_have_count(0)
    # Wait for both the parent layout and the sandbox to be ready.
    page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))')
    frame.wait_for_load_state('load')
    frame.locator('#insert').click()
    expect(frame.locator('.action')).to_have_count(1)
    expect(action).to_have_count(1)
    expect(receipt).to_have_count(1)
    assert frame.locator('.action').get_attribute('id') is None
    assert frame.locator('[data-id=receipt-17]').get_attribute('id') is None
    action.click()
    expect(page.locator('#object-name')).to_have_text('button.action · Deliver parcel')
    expect(page.locator('#object-path')).to_contain_text('main#mount/button.action · Deliver parcel')
    page.locator('#transform-position-x').fill('24')
    page.locator('#apply-transform').click()
    expect(page.locator('#undo-transform')).to_be_enabled()
    assert frame.locator('.action').evaluate('el=>new DOMMatrix(getComputedStyle(el).transform).m41')==24

    page.locator('#pause-button').click()
    expect(page.locator('#pause-label')).to_have_text('暂停')
    watch=watch_tree(page)
    frame.locator('#count').click()
    expect(frame.locator('#counter')).to_have_text('Counted')
    assert_tree_unchanged(watch)
    expect(action).to_have_attribute('aria-pressed','true')
    frame.locator('#remove').click()
    expect(action).to_have_count(0)
    expect(receipt).to_have_count(0)
    expect(page.locator('#clear-selection')).to_be_disabled()
    expect(page.locator('#inspect-empty')).to_be_visible()

    frame.locator('#custom').click()
    expect(page.locator('#adapter-label')).to_have_text('custom')
    actor=rows.filter(has_text='Scene actor')
    expect(actor).to_be_visible()
    expect(rows).to_have_count(1)
    actor.click()
    expect(page.locator('#object-path')).to_have_text('level/actor')
    watch=watch_tree(page)
    frame.locator('#churn').click()
    expect(frame.locator('#counter')).to_have_text('Changed DOM')
    assert_tree_unchanged(watch)
    expect(rows).to_have_count(1)
    expect(actor).to_have_attribute('aria-pressed','true')
    page.locator('#transform-position-x').fill('9')
    page.locator('#apply-transform').click()
    expect(page.locator('#transform-status')).to_contain_text('已应用')
    assert frame.evaluate("playableReviewScene.inspect('virtual').position[0]")==9
    return {'asynchronousAriaAndDataLabels':True,'liveObjectTransform':True,'textOnlyTreeRebuilds':0,
            'deletionClearsSelection':True,'lateCustomAdapter':True,'customTreeRebuildsDuringDomChanges':0,
            'customObjectTransform':True}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--html',type=Path,default=WORKBENCH)
    args=parser.parse_args()
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome')
        page=browser.new_page(offline=True,viewport={'width':1440,'height':960})
        errors=[]
        page.on('pageerror',lambda err:errors.append(str(err)))
        results=verify(page,args.html)
        assert not errors,errors
        print(json.dumps({**results,'offline':True,'browser':browser.version,
                          'sha256':hashlib.sha256(args.html.read_bytes()).hexdigest()}))
        browser.close()

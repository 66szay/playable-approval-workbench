"""Offline Cocos state seeks and real pointer hits, with separate UI and RAF timings."""
import argparse
import hashlib
import json
import math
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, drag_axis, live_frame, read_export
from verify_cocos_replay import RV, contacts_at, walk


MONITOR = """() => {
  const screen=document.querySelector('#timeline-screen');
  const slider=document.querySelector('#timeline-seek');
  window.samples=[];
  window.candidates=window.images=0;
  new MutationObserver(records=>{
    for(const row of records)for(const el of row.addedNodes)
      if(el.id==='replay-candidate') candidates++;
  }).observe(document.body,{childList:true,subtree:true});
  addEventListener('message',({source,data})=>{
    if(source!==document.querySelector('#game-frame')?.contentWindow||data?.type!=='recordedFrame')return;
    const {stateOnly,serial,stop,metrics,localState,blob,stateBytes,sampleCost}=data.payload;
    if(!stateOnly||blob)images++;
    if(localState==='cocos')samples.push({serial,stop,ms:metrics.elapsedMs,stateBytes,sampleCost});
  });
  const painted=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  window.seekState=async sample=>{
    const start=performance.now();
    await new Promise((resolve,reject)=>{
      const observer=new MutationObserver(()=>{
        if(screen.dataset.method==='unavailable'||candidates)fail();
        if(screen.dataset.rendered!==String(sample.serial))return;
        observer.disconnect();
        clearTimeout(timer);
        if(screen.dataset.method==='cocos')resolve();
        else fail();
      });
      const fail=()=>{
        observer.disconnect();
        clearTimeout(timer);
        reject(Error(JSON.stringify({wanted:sample,screen:screen.dataset,candidates})));
      };
      const timer=setTimeout(fail,10000);
      observer.observe(screen,{attributes:true});
      slider.value=sample.ms;
      slider.dispatchEvent(new Event('input',{bubbles:true}));
    });
    const ack=performance.now()-start;
    await painted();
    return {serial:sample.serial,ack,afterTwoRAF:performance.now()-start};
  };
  window.clickTimes=[];
  document.addEventListener('click',event=>{
    if(event.target.id!=='timeline-image')return;
    const start=performance.now();
    const observer=new MutationObserver(async()=>{
      const box=document.querySelector('.history-box:last-child');
      if(!box)return;
      observer.disconnect();
      const ack=performance.now()-start;
      await painted();
      clickTimes.push({id:box.dataset.nodeId,ack,afterTwoRAF:performance.now()-start});
    });
    observer.observe(document.querySelector('#history-highlights'),{childList:true});
  },true);
}"""


def quantiles(rows):
    def summarize(field):
        data = sorted(point[field] for point in rows)
        return {name: round(data[math.ceil(len(data)*p)-1], 2)
                for name, p in [('p50', .5), ('p95', .95), ('max', 1)]}
    return {'count': len(rows), 'ackMs': summarize('ack'), 'afterTwoRAFMs': summarize('afterTwoRAF')}


def pause(page):
    count = page.evaluate('samples.length')
    page.wait_for_function('n=>samples.length>=n+4', arg=count)
    page.locator('#pause-button').click()
    page.wait_for_function('n=>samples.length>n && samples.at(-1).stop', arg=count)
    # Manual pause opens the editor camera. The history renderer and reference
    # rays must both use the game's original camera.
    expect(page.locator('#world-overlay')).to_be_visible()
    page.locator('#world-toggle').click()
    expect(page.locator('#world-overlay')).to_be_hidden()
    return page.evaluate('samples.find(s=>s.ms===samples.at(-1).ms)')


def inspect_history_tree(page, player_id, out):
    loc = page.locator
    expect(loc('#tree-heading')).to_have_text('对象层级 · 历史')
    expect(loc('#tree-search')).to_have_value('')
    expect(loc('#tree-list .tree-item[aria-pressed=true]')).to_have_count(0)
    loc('#tree-search').fill('CampPlayerController')
    player = loc(f'#tree-list .tree-item[data-node-id="{player_id}"]')
    expect(player).to_have_count(1)
    expect(loc('#tree-list .tree-item')).to_have_count(1)
    player.click()
    expect(player).to_have_attribute('aria-pressed', 'true')
    expect(loc('#history-name')).to_have_text('Player')
    expect(loc('#history-path')).to_have_text(player.get_attribute('title'))
    expect(loc('#history-components')).to_contain_text('CampPlayerController')
    for label in ['局部位置', '旋转 °', '缩放', '世界位置']:
        expect(loc('#history-fields')).to_contain_text(label)
    expect(loc('#history-inspection :is(form, input)')).to_have_count(0)
    expect(loc('#transform-form')).to_be_hidden()
    properties = loc('#history-fields').inner_text()
    expect(loc('.history-box')).to_have_attribute('data-node-id', player_id)
    expect(loc('#pick-button')).to_have_attribute('aria-pressed','true')
    page.keyboard.press('w')
    expect(loc('#timeline-screen .rv-handle[data-tool=move][data-axis=x]')).to_be_visible()
    drag_axis(page, 'move', 'x', 20, 0)
    expect(loc('#history-fields')).to_have_text(properties, use_inner_text=True)
    loc('#history-propose').click()
    proposed = loc('#history-edit-transforms [data-field=position][data-axis=x]')
    original = float(proposed.get_attribute('title').split()[-1])
    suggestion = float(proposed.input_value())
    assert suggestion != original
    loc('#history-edit-cancel').click()
    page.keyboard.press('Control+z')
    loc('#history-propose').click()
    assert float(proposed.input_value()) == original
    loc('#history-edit-cancel').click()
    page.keyboard.press('q')
    expect(loc('#pick-button')).to_have_attribute('aria-pressed','true')
    expect(loc('button[data-tool=move]')).to_have_attribute('aria-pressed','false')
    page.screenshot(path=out / 'player-tree.png', animations='disabled')
    loc('#history-save').click()
    loc('#clear-selection').click()
    expect(loc('#tree-list .tree-item[aria-pressed=true]')).to_have_count(0)
    expect(loc('.history-box')).to_have_count(0)
    expect(loc('#history-values')).to_be_hidden()
    expect(loc('#clear-selection')).to_be_disabled()
    expect(loc('#tree-search')).to_have_value('CampPlayerController')
    return suggestion


def verify(page, args):
    loc = page.locator
    sha256 = hashlib.sha256(args.html.read_bytes()).hexdigest()
    page.goto(args.html.resolve().as_uri())
    assert sha256 == hashlib.sha256(args.html.read_bytes()).hexdigest(), 'Build changed during page load'
    page.evaluate(MONITOR)
    loc('#file-input').set_input_files(args.game.resolve())
    expect(loc('#adapter-label')).to_have_text('cocos', timeout=60000)
    frame = live_frame(page)
    frame.wait_for_function("cc.director.getScene().getComponentInChildren('RepairTripFlow')?.screen==='camp'")
    walk(page, 1, False)
    first = pause(page)
    past = frame.evaluate(RV)
    contacts = contacts_at(frame)
    loc('#pause-button').click()
    frame.wait_for_function('!cc.director.isPaused()', polling=30)
    walk(page, -1, False)
    last = pause(page)
    live = frame.evaluate(RV)
    assert live['position'] != past['position']
    player_id = frame.evaluate("cc.director.getScene().getComponentInChildren('RepairTripFlow').player.node.uuid")
    # Remember a different live selection and search. Neither should enter the
    # historical model, and both should reappear on return.
    saved = contacts[0]
    search = loc('#tree-search')
    selected = loc('#tree-list .tree-item[aria-pressed=true]')
    search.fill(saved['name'])
    loc(f'#tree-list .tree-item[data-node-id="{saved["id"]}"]').click()
    expect(loc('#object-name')).to_have_text(saved['name'])
    expect(selected).to_have_attribute('data-node-id', saved['id'])
    clock = '() => [performance.now(),cc.director.getTotalFrames(),cc.director.isPaused()]'
    frozen = frame.evaluate(clock)
    first_seek = page.evaluate('s=>seekState(s)', first)
    after_first_seek = frame.evaluate(clock)
    assert frame.evaluate(RV)['position'] == past['position']
    assert loc('#timeline-image').evaluate("el=>el.tagName==='DIV'")
    suggestion = inspect_history_tree(page, player_id, args.out)
    rect = loc('#timeline-image').bounding_box()
    for i in range(10):
        contact = contacts[i % len(contacts)]
        page.mouse.click(rect['x'] + rect['width'] * contact['x'], rect['y'] + rect['height'] * contact['y'])
        page.wait_for_function('i=>clickTimes.length>i', arg=i, timeout=5000)
        expect(loc('.history-box')).to_have_attribute('data-node-id', contact['id'])
        expect(loc('#history-name')).to_have_text(contact['name'])
        expect(loc('#history-fields')).to_contain_text('世界位置')
        expect(search).to_have_value('')
        expect(selected).to_have_attribute('data-node-id', contact['id'])
        expect(selected).to_have_attribute('title', contact['path'])
    clicks = page.evaluate('clickTimes')
    page.screenshot(path=args.out / 'history.png')
    loc('#history-save').click()
    records = read_export(page)['sessions'][0]['records']
    tree_note = next(r for r in records if (r.get('target') or {}).get('history', {}).get('source') == 'hierarchy')
    assert tree_note['historyAction'] == 'transform' and tree_note['kind'] == 'annotation'
    assert tree_note['after']['position'][0] == suggestion
    assert any(r.get('historyAction') == 'undo' and r['undoOf'] == tree_note['id'] for r in records)
    player = tree_note['target']
    assert player['id'] == player_id and tree_note['recordedFrame'] == first['serial']
    assert player['worldPosition'] == [past['position'][axis] for axis in ('x', 'y', 'z')]
    assert tree_note['screenshot']['dataUrl'].startswith('data:image/jpeg;base64,')
    note = next(r for r in reversed(records) if r['kind'] == 'annotation')
    assert note['target']['history']['source'] == 'state-hit' and note['recordedFrame'] == first['serial']
    assert note['screenshot']['dataUrl'].startswith('data:image/jpeg;base64,')
    assert note['screenshot']['dataUrl'] == tree_note['screenshot']['dataUrl']
    timings = page.evaluate("""async ([a,b])=>{
      const series=samples.filter((s,i)=>s.ms>=a.ms&&s.ms<=b.ms&&s.ms!==samples[i-1]?.ms);
      if(series.length<5)throw Error('Insufficient distinct samples');
      const hits=[];
      for(let n=0;n<3;n++)for(const direction of [1,-1])
        for(let step=1;step<=4;step++){
          const k=direction>0?step:4-step;
          hits.push(await seekState(series[Math.round((series.length-1)*k/4)]));
        }
      return hits;
    }""", [first, last])
    assert after_first_seek == frame.evaluate(clock) == frozen, (frozen, after_first_seek, frame.evaluate(clock))
    assert frame.evaluate(RV)['position'] == past['position']
    expect(loc('.history-box')).to_have_count(0)
    expect(selected).to_have_count(0)
    search.fill('Player')
    loc('#timeline-live').click()
    frame.wait_for_function("""pos=>{
      const p=cc.director.getScene().getComponentInChildren('RepairTripFlow').player.node.worldPosition;
      return p.x===pos.x&&p.z===pos.z;
    }""", arg=live['position'], polling=30, timeout=5000)
    assert frame.evaluate(RV) == live, (live, frame.evaluate(RV))
    assert frame.evaluate(clock) == frozen, (frozen, frame.evaluate(clock))
    assert frame == live_frame(page)
    expect(loc('#tree-heading')).to_have_text('对象层级')
    expect(loc('#history-inspection')).to_be_hidden()
    expect(search).to_have_value(saved['name'])
    expect(selected).to_have_attribute('data-node-id', saved['id'])
    expect(loc('#object-name')).to_have_text(saved['name'])
    page.screenshot(path=args.out / 'live-restored.png')
    counts = page.evaluate('({images,candidates,samples:samples.length,estimatedStateBytes:samples.at(-1).stateBytes})')
    assert counts['images'] == counts['candidates'] == 0, counts
    loc('#pause-button').click()
    frame.wait_for_function('!cc.director.isPaused()', polling=30)
    walk(page, 1, False)
    assert frame.evaluate(RV)['position'] != live['position']
    return {
        'sha256': sha256, 'game': args.game.name,
        'engine': frame.evaluate('cc.ENGINE_VERSION'), 'chrome': page.context.browser.version,
        'viewport': frame.evaluate('[innerWidth,innerHeight]'), 'offline': True, 'counts': counts,
        'firstSeek': first_seek, 'firstHit': clicks[0], 'seeks': quantiles(timings), 'hits': quantiles(clicks),
        'frozenClock': {'gameTimeMs': frozen[0], 'totalFrames': frozen[1], 'paused': frozen[2]},
        'historicalPlayer': past['position'], 'livePlayer': live['position'],
        'historyTree': {'target': player, 'clearSelection': True, 'viewportLinked': True, 'restoredLive': saved,
                        'transformAnnotation': {'before': tree_note['before'], 'after': tree_note['after'],
                                                'undo': True, 'approvalPrefill': True, 'handShortcut': True}},
        'note': note['target'], 'restoredAndResumed': True, 'rawSeeks': timings, 'rawHits': clicks,
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--html', type=Path, default=WORKBENCH)
    parser.add_argument('--game', type=Path, required=True, help='Cocos RV repair standalone HTML')
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        page = browser.new_page(offline=True, viewport={'width': 1500, 'height': 980})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        result = verify(page, args)
        assert not errors, errors
        (args.out / 'verification.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
        print(json.dumps({k:v for k,v in result.items() if not k.startswith('raw')}, ensure_ascii=False))
        browser.close()

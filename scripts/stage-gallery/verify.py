"""Exercise the two local Cocos projects via offline workbench UI."""
from pathlib import Path
import json, sys
from inputs import HERE, source, bench, digest, DOOR_PHASES
from playwright.sync_api import sync_playwright,expect

rv="""() => {
 const f=window.cc?.director?.getScene()?.getComponentInChildren('RepairTripFlow');
 if (!f?.ready || f.screen==='opening') return null;
 return {id:window.__PLAYABLE_STAGE__,screen:f.screen,level:f.stage,repair:f.repairOnly,coins:f.coins,driving:f.departure.drive.node.activeInHierarchy};
}"""
door="""() => {
 const r=window.cc?.director?.getScene()?.getComponentInChildren('EscortRun');
 const m=r?.model, gate=r?.visuals?.door?.current;
 if (!m || !gate) return null;
 return {id:window.__PLAYABLE_STAGE__,phase:m.phase,started:m.started,time:m.time,
   gate:m.gate,gateMax:m.t?.木门耐久 ?? 100,firstHit:m.t?.首波撞击,
   wood:m.wood,gold:m.gold,kills:m.rifleKills,rifle:m.player.rifle,
   streetGate:gate.name,gateVisible:gate.activeInHierarchy};
}"""


def assert_state(project, stage, state):
    assert state and state['id'] == stage, state
    if project == 'rv':
        assert state['driving'] == (stage == 'travel') and state['repair'] == (stage == 'repair'), state
        assert state['level'] == (3 if stage == 'travel' else 0), state
    else:
        assert state['phase'] == (DOOR_PHASES[stage] if stage else 0), state
        assert state['started'] is False and state['streetGate'] == '防守木门', state
        # 后续阶段也可能再次破门。快进后木门显隐取决于剩余耐久。
        hp, maximum = state['gate'], state['gateMax']
        assert maximum > 0 and 0 <= hp <= maximum, state
        assert state['gateVisible'] == (hp > 0), state
        if stage in ('', 'breach'):
            assert hp > 0, state
            if state.get('firstHit') is not None:
                assert hp == min(maximum, state['firstHit']), state
            elif stage == 'breach':
                assert hp < maximum, state
        if stage == 'repair': assert state['gate'] == 0 and state['wood'] >= 100, state
        if stage == 'weapon': assert hp == maximum and not state['rifle'], state
        if stage == 'drone': assert state['rifle'] and 0 < state['kills'] < 5, state
        if stage == 'district': assert state['gold'] >= 160 and state['rifle'], state


def run(browser, edition, project):
    wb=bench(edition)
    info, items, _ = source(project)
    game, stages, read = Path(info['file']), [s['id'] for s in items], rv if project == 'rv' else door
    page=browser.new_page(offline=True,viewport={'width':1550,'height':960},accept_downloads=True)
    label=project+'-'+edition
    out={**info,'workbench':edition,'sha256':digest(wb.read_bytes()),'runs':[], 'errors':[],'external':[],'pictures':{}}
    page.on('pageerror',lambda e:out['errors'].append(str(e)[:350]))
    page.on('request',lambda r:out['external'].append(r.url[:140]) if r.url.startswith(('https:','http:')) and not r.url.startswith('http://127.0.0.1:43127/launcher/') else None)
    page.set_default_timeout(20000)
    find=page.locator
    def verify(stage,kind='select'):
        expect(find('#game-frame')).to_be_visible()
        frame=find('#game-frame').element_handle().content_frame()
        frame.wait_for_function('() => ('+read+')()?.id === '+json.dumps(stage), timeout=60000)
        initial=frame.evaluate(read)
        page.wait_for_timeout(420)
        state=frame.evaluate(read)
        print(label,stage,kind,state,flush=True)
        out['runs'].append({'action':kind,**state})
        assert_state(project, stage, state)
        if project == 'door': assert state == initial, '等待输入时阶段进度发生变化'
        expect(find('#pause-button')).to_be_enabled()
        if kind=='select':
            picture = label+'-'+(stage or 'full')+'.png'
            out['pictures'][picture] = digest(find('#game-frame').screenshot(path=HERE/picture))
    try:
        page.goto(wb.as_uri())
        find('#file-input').set_input_files(game)
        verify('')
        for i,id in enumerate(stages):
            find('#scene-switch').click()
            expect(find('#stage-list button')).to_have_count(len(stages))
            if not i:
                find('#scene-menu').screenshot(path=HERE/(label+'-menu.png'))
            row=find(f'#stage-list [data-stage="{id}"]')
            title=row.locator('strong').inner_text()
            assert title == items[i]['name']
            row.click()
            expect(find('#scene-label')).to_have_text(title)
            verify(id)
        find('#scene-switch').click()
        expect(find('#stage-list [aria-pressed=true]')).to_have_attribute('data-stage',stages[-1])
        page.screenshot(path=HERE/(label+'-overview.png'))
        with page.expect_download() as download:
            find('#stage-export').click()
        import tempfile
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/'demo.html'
            download.value.save_as(path)
            check=browser.new_page(offline=True, viewport={"width":390,"height":760})
            check.goto(path.as_uri(),wait_until='domcontentloaded')
            check.wait_for_function('() => ('+read+')()?.id === '+json.dumps(stages[-1]),timeout=60000)
            out['standalone']=check.evaluate(read)
            assert_state(project, stages[-1], out['standalone'])
            check.close()
        old=find('#game-frame').element_handle()
        find('#restart-button').click()
        old.wait_for_element_state('hidden')
        verify(stages[-1],'restart')
        find('#scene-switch').click()
        find('#scene-restart').click()
        expect(find('#scene-label')).to_have_text('完整作品')
        verify('','return')
        assert not out['errors'] and not out['external'],[out['errors'][:2],out['external'][:2]]
        assert source(project)[0] == info and digest(wb.read_bytes()) == out['sha256'], '验收期间构建已变更'
        out['passed']=True
    except Exception:
        page.screenshot(path=HERE/(label+'-failure.png'))
        print('FAILED',out['errors'][:2],out['external'][:2],flush=True)
        raise
    finally:
        (HERE/(label+'.json')).write_text(json.dumps(out,ensure_ascii=False,indent=2),'utf-8')
        page.close()

if __name__ == '__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',args=['--enable-unsafe-swiftshader'])
        for arg in sys.argv[1:] or ['rv-full','door-full','rv-lite','door-lite']:
            project,edition=arg.split('-')
            run(browser,edition,project)
        browser.close()

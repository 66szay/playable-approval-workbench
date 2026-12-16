"""Run with Python, Playwright and desktop Chrome: python verify-params.py PATH_TO_WORKBENCH"""
import json
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def playable(live):
    source = """<!doctype html><meta charset=utf-8><title>Parameter probe</title>
      <button id="advance">Advance</button><output id="score">0</output>
      <script>
      window.runID = Math.random();
      const declared = [
        {path:'game.speed', label:'Speed', group:'Gameplay', type:'range', default:2, options:{min:1,max:9,step:1}},
        {path:'game.enabled', label:'Enabled', group:'Gameplay', type:'boolean', default:true},
        {path:'build.id', label:'Build', type:'string', default:'example',readonly:true}
      ];
      const settings = Object.assign(Object.fromEntries(declared.map(f=>[f.path,f.default])),window.__PC_PARAMS__?.values);
      advance.onclick = () => {if(settings['game.enabled'])score.textContent = +score.textContent + settings['game.speed'];};
      LIVE_HANDLER
      const report={version:2,descriptors:declared,values:{...settings}};
      let bridge=window.__PARAMS_BRIDGE__;
      try { bridge=window.top.__PARAMS_BRIDGE__ || bridge; } catch {}
      if(bridge) bridge(report);
      </script>"""
    handler = "window.playableReviewParams={apply(delta){Object.assign(settings,delta)}};" if live else ""
    return source.replace("LIVE_HANDLER", handler).encode()


def frame(page):
    return page.locator('#game-frame').element_handle().content_frame()


def edit_speed(page, value):
    row = page.locator('.param-item[data-path="game.speed"]')
    input_box = row.locator('input[type=number]')
    input_box.fill(str(value))
    input_box.press('Tab')


def run(path):
    with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        context = browser.new_context(offline=True, viewport={'width':1440,'height':960})
        page = context.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror',lambda e: errors.append(str(e)))
        page.goto(path.as_uri())
        expect(page.locator('#stage-empty')).to_be_visible()
        assert page.locator('#game-frame').count() == 0
        page.locator('[data-pj=empty]').click()
        params = page.locator('[data-work=params]')
        assets = page.locator('[data-work=assets]')
        params.click()
        expect(page.locator('#params-pane')).to_be_visible()
        expect(page.locator('#assets-pane')).to_be_hidden()
        expect(page.locator('#params-refresh')).to_be_disabled()
        expect(page.locator('#assets-pane #params-fields')).to_have_count(0)
        for live in [True,False]:
            page.locator('#file-input').set_input_files({'name':'probe.html','mimeType':'text/html','buffer':playable(live)})
            speed = page.locator('.param-item[data-path="game.speed"]')
            expect(speed.locator('input[type=number]')).to_have_value('2')
            before = frame(page).evaluate('runID')
            frame(page).locator('#advance').click()
            edit_speed(page, 7)
            if live:
                expect(page.locator('#params-status')).to_contain_text('已应用')
            else:
                expect(speed.locator('input[type=number]')).to_have_value('7')
                # Startup-only settings replace the iframe. Resolve its content
                # on each retry instead of retaining the detaching document.
                expect(page.frame_locator('#game-frame').locator('#score')).to_have_text('0')
            game = frame(page)
            assert (before == game.evaluate('runID')) == live
            token = game.evaluate('runID')
            assets.click()
            expect(page.locator('#params-pane')).to_be_hidden()
            expect(page.locator('#assets-pane')).to_be_visible()
            params.click()
            expect(page.locator('#params-pane')).to_be_visible()
            expect(speed.locator('input[type=number]')).to_have_value('7')
            assert frame(page).evaluate('runID') == token
            game.locator('#advance').click()
            expect(game.locator('#score')).to_have_text('9' if live else '7')
            with page.expect_download() as info:
                page.locator('#export-game').click()
            saved = Path(temp)/'variant.html'
            info.value.save_as(saved)
            standalone = context.new_page()
            standalone.goto(saved.as_uri())
            standalone.locator('#advance').click()
            expect(standalone.locator('#score')).to_have_text('7')
            standalone.close()
            page.locator('#file-input').set_input_files(saved)
            expect(speed.locator('input[type=number]')).to_have_value('7')
            speed.locator('.param-default').click()
            expect(speed.locator('input[type=number]')).to_have_value('2')
            expect(page.locator('.param-item[data-path="build.id"] input')).to_be_disabled()
        page.locator('#file-input').set_input_files({'name':'live.html','mimeType':'text/html','buffer':playable(True)})
        expect(page.locator('.param-item[data-path="game.speed"] input[type=number]')).to_have_value('2')
        page.locator('#params-search').fill('enabled')
        expect(page.locator('.param-item')).to_have_count(1)
        page.locator('#params-search').fill('')
        profile={'format':'html-shell-profile','version':1,'name':'Preset','values':{'game.speed':5,'game.enabled':False,'other':11,'build.id':'immutable'},'字段类型':{'game.speed':'range'},'binaryPaths':[['game.enabled','bytes']]}
        page.locator('#params-file').set_input_files({'name':'values.json','mimeType':'application/json','buffer':json.dumps(profile).encode()})
        expect(page.locator('#params-status')).to_contain_text('跳过 3 项')
        with page.expect_download() as info:
            page.locator('#params-export').click()
        result=json.loads(Path(info.value.path()).read_bytes())
        assert result['format']=='html-shell-profile' and result['values']['game.speed']==5 and 'build.id' not in result['values']
        page.locator('#params-defaults').click()
        expect(page.locator('.param-item[data-path="game.speed"] input[type=number]')).to_have_value('2')
        page.locator('#file-input').set_input_files({'name':'plain.html','mimeType':'text/html','buffer':b'<html><p>Static</p></html>'})
        expect(page.locator('#params-status')).to_contain_text('未报告')
        expect(page.locator('#params-fields')).to_be_empty()
        expect(page.locator('#params-filter')).to_be_hidden()
        expect(page.locator('#params-actions')).to_be_hidden()
        expect(page.locator('#params-refresh')).to_be_enabled()
        assert not errors, errors
        browser.close()
        print('PASS: independent parameter and asset panes, same game session, live and startup-only edits, offline export and reimport, defaults, profiles, read-only fields and source switching')


if __name__ == '__main__':
    run(Path(sys.argv[1]).resolve())

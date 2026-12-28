"""Exercise curve drafts in isolated offline dialogs, with no service or approval writes."""
import re
import subprocess

from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT, WORKBENCH
from verify_curves import MOTION, POINTS, drag_middle, edit


def dialog_modules():
    # Keep the workbench bootstrap and collaboration service out of this test.
    return subprocess.check_output([
        'node', '-e', """
        const result = require('esbuild').buildSync({
          stdin: { resolveDir: process.cwd(), contents: `
            export { createHistoryEdits } from './src/approval/history-edits.js';
            export { planEditor } from './src/collaboration/plan-editor.js';
            export { controls } from './src/collaboration/elements.js';
          ` },
          bundle: true, write: false, format: 'iife', globalName: 'draftUI',
        });
        process.stdout.write(result.outputFiles[0].contents);
        """,
    ], cwd=ROOT, encoding='utf-8')


def setup(page, html, modules):
    source = html.read_text(encoding='utf-8')
    styles = re.search(r'<style>.*?</style>', source, re.DOTALL)[0]
    body = re.search(r'<body[^>]*>', source)[0]
    dialogs = ''.join(re.findall(r'<dialog id="(?:history-edit-dialog|co-dialog)".*?</dialog>', source, re.DOTALL))
    page.set_content('<!doctype html>' + styles + body + dialogs + '</body>')
    page.add_script_tag(content=modules)
    page.evaluate("""points => {
      const field = {path:'fx.motion', label:'位移', type:'curve', value:points};
      const parameters = [field, {...field, path:'hidden', hidden:true},
        {...field, path:'locked', readonly:true}, {...field, path:'native', target:{injector:'binary'}}];
      const frame = {serial:7, ms:300, metrics:{frame:12}, params:parameters};
      const snapshot = {id:'test', packages:[{id:'base',name:'sample',base:true}], changes:{},
        parameters:parameters.map(p => ({...p, default:[]}))};
      const records = [], plans = [], writes = [];
      window.playableReviewParams = {apply: patch => writes.push(patch)};
      const history = draftUI.createHistoryEdits({
        toast:()=>{}, record:(kind, data)=>records.push({kind, data})
      });
      const ui = draftUI.controls(msg => {throw Error(msg)});
      window.test = {records, plans, writes, frame, snapshot, history,
        openHistory:()=>history.open(frame),
        openPlan:()=>draftUI.planEditor({ui, snapshot, submit:plan=>plans.push(plan)})};
    }""", MOTION)


def check_layout(page, row):
    expect(row.locator(POINTS)).to_have_count(3)
    for width in (320, 390, 1440):
        page.set_viewport_size({'width': width, 'height': 960})
        sizes = row.evaluate("""row => {
          const container = row.closest('#history-edit-dialog, #co-dialog-body');
          return [row.querySelector('.curve-chart').clientWidth, row.clientWidth,
                  container.scrollWidth, container.clientWidth];
        }""")
        assert sizes[0] >= sizes[1] * .9 and sizes[2] <= sizes[3] + 1, (width, sizes)


def invalid_json(row, button):
    row.locator('[data-raw]').click()
    raw = row.locator('.param-json')
    raw.fill('[{"time": 1}]')
    raw.press('Tab')
    expect(raw).to_have_attribute('aria-invalid', 'true')
    button.click()


def history_suggestion(page):
    row = page.locator('#history-edit-params > .param-field')
    page.evaluate('test.openHistory()')
    expect(row).to_have_count(1)
    check_layout(page, row)
    drag_middle(page, row)
    page.locator('#history-edit-cancel').click()
    assert page.evaluate('[test.history.pending, test.records]') == [[], []]

    page.evaluate('test.openHistory()')
    expect(row.locator('[data-curve-value]')).to_have_value('2')
    save = page.locator('#history-edit-save')
    invalid_json(row, save)
    expect(page.locator('#history-edit-status')).to_contain_text('修正')
    assert page.evaluate('test.records') == []
    edit(row, 'value', -3)
    save.click()
    expect(page.locator('#history-edit-dialog')).to_be_hidden()
    pending, records = page.evaluate('[test.history.pending, test.records]')
    assert len(pending) == len(records) == 1 and records[0]['kind'] == 'historyProposal'
    assert pending[0]['status'] == 'pending' and pending[0]['recordedFrame'] == 7
    assert pending[0]['parameters'] == records[0]['data']['parameters'] == [{
        'path': 'fx.motion', 'type': 'curve', 'label': '位移', 'before': MOTION,
        'after': [MOTION[0], dict(MOTION[1], value=-3), MOTION[2]],
    }]


def plan_variants(page):
    dialog = page.locator('#co-dialog')
    rows = dialog.locator('.co-field')
    add = dialog.get_by_role('button', name='＋ 添加参数', exact=True)
    review = dialog.get_by_role('button', name='预检并查看差异')
    page.evaluate('test.openPlan()')
    add.click()
    expect(rows.locator('select option')).to_have_count(1)
    check_layout(page, rows.first)
    edit(rows.first, 'time', 1.5)
    dialog.get_by_role('button', name='取消').click()
    assert page.evaluate('test.plans') == []

    page.evaluate('test.openPlan()')
    add.click()
    expect(rows.first.locator('[data-curve-time]')).to_have_value('0')
    invalid_json(rows.first, review)
    expect(page.locator('#co-dialog-error')).to_contain_text('fx.motion')
    assert page.evaluate('test.plans') == []
    edit(rows.first, 'time', 2)
    dialog.get_by_role('button', name='＋ 增加一组参数').click()
    add.last.click()
    expect(rows.last.locator('[data-curve-time]')).to_have_value('0')
    edit(rows.last, 'value', 4.5)
    review.click()
    [plan] = page.evaluate('test.plans')
    assert plan['snapshotId'] == 'test' and plan['packageIds'] == ['base']
    assert [v['overrides']['fx.motion'] for v in plan['variants']] == [
        [MOTION[0], dict(MOTION[1], time=2), MOTION[2]],
        [MOTION[0], dict(MOTION[1], value=4.5), MOTION[2]],
    ]


if __name__ == '__main__':
    modules = dialog_modules()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        for html in (WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')):
            page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 960})
            errors = []
            page.on('pageerror', lambda error, log=errors: log.append(str(error)))
            page.on('request', lambda request, log=errors: log.append(request.url))
            page.set_default_timeout(5000)
            setup(page, html, modules)
            if html == WORKBENCH:
                history_suggestion(page)
            plan_variants(page)
            assert page.evaluate('[test.frame.params[0].value, test.snapshot.parameters[0].value, test.writes]') == [
                MOTION, MOTION, [],
            ]
            assert not errors, errors
            page.close()
            print('PASS', html.name, 'isolated curve drafts, validation and dialog layout')
        browser.close()

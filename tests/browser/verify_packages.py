"""Offline HTML, ZIP, profile, switching, and approval UI regression."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile
from playwright.sync_api import sync_playwright, expect
from review_test_support import APPROVAL_DEMO


def check_demo_approval(page, name, original):
    """Only the bundled non-production fixture exercises the approved download."""
    dialog = page.locator('#pkg-approval')
    page.locator('#pkg-check').click()
    expect(dialog).to_be_visible()
    expect(page.locator('#pkg-subject')).to_contain_text(name)
    expect(page.locator('#pkg-scene-note')).to_have_value('')
    expect(page.locator('#pkg-param-note')).to_have_value('')
    page.locator('#pkg-scene-note').fill('仅回归夹具。已点击积分领取按钮。')
    page.locator('#pkg-param-note').fill('仅回归夹具。单次积分改成 7 后点击领取，积分从 0 变成 7。')
    page.locator('#pkg-reviewer').fill('自动回归测试')
    with page.expect_download() as event:
        dialog.locator('[value=approve]').click()
    assert event.value.suggested_filename == 'workbench.approval.json'
    approved = json.loads(Path(event.value.path()).read_bytes())
    assert approved['decision'] == 'approved'
    expected = hashlib.sha256(original).hexdigest()
    assert approved['html_sha256'] == expected, (name, approved['html_sha256'], expected)
    assert approved['reviewer'] == '自动回归测试'
    assert approved['runtime_nodes'] == [node['id'] for node in approved['manifest']['nodes']]
    assert approved['runtime_paths'] == sorted(field['path'] for field in approved['manifest']['parameters'])
    reward = next(f for f in approved['manifest']['parameters'] if f['path'] == 'reward.points')
    assert reward['default'] == 2, 'The approval belongs to the original, not the adjusted preview'


def check_incomplete_bindings(page, demo):
    # Change only the demo selector, keeping the real DOM and gameplay intact.
    broken = demo.read_bytes().replace(b'"selector":"#collect"', b'"selector":"#missing"')
    assert broken != demo.read_bytes()
    page.locator('#file-input').set_input_files(
        {'name': 'unbound.html', 'mimeType': 'text/html', 'buffer': broken})
    expect(page.locator('#file-name')).to_have_text('unbound.html')
    expect(page.frame_locator('#game-frame').locator('#score')).to_have_text('0')
    page.locator('[data-work=packages]').click()
    page.locator('#pkg-check').click()
    expect(page.locator('#pkg-summary')).to_contain_text('积分领取按钮（未绑定）')
    expect(page.locator('#pkg-approval [value=approve]')).to_be_disabled()
    expect(page.locator('#pkg-approval [value=changes]')).to_be_enabled()
    page.keyboard.press('Escape')


def verify(workbench, example, out):
    out.mkdir(parents=True, exist_ok=True)
    is_demo = example == APPROVAL_DEMO
    original = example.read_bytes()
    # Different hashes distinguish the two originals and their modified exports.
    second = original + b'\n<!-- second offline fixture -->\n'
    errors = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', headless=True)
        ctx = browser.new_context(viewport={'width':1440, 'height':900}, accept_downloads=True, offline=True)
        p = ctx.new_page()
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.set_default_timeout(6000)
        p.goto(workbench.resolve().as_uri())
        if is_demo:
            p.locator('#skill-guide-button').click()
            with p.expect_download() as event:
                p.locator('#skill-guide a[download="approval-demo.html"]').click()
            assert event.value.suggested_filename == example.name
            assert Path(event.value.path()).read_bytes() == original.replace(b'\r\n', b'\n')
            p.keyboard.press('Escape')
        p.locator('#file-input').set_input_files(example)
        frame = p.frame_locator('#game-frame')
        expect(frame.locator('#score')).to_have_text('0')
        p.locator('[data-work=params]').click()
        control = p.locator('[data-path="reward.points"] input[type=number]').first
        expect(control).to_be_attached()
        if not control.is_visible():
            p.locator('details:has([data-path="reward.points"]) summary').first.click()
        control.fill('7')
        control.press('Tab')
        frame.locator('#collect').click()
        expect(frame.locator('#score')).to_have_text('7')
        p.locator('[data-work=packages]').click()
        expect(p.locator('#pkg-count')).to_have_text('1 个')
        p.locator('#pkg-delta').click()
        expect(p.locator('#pkg-profiles .pkg-row')).to_have_count(1)
        with p.expect_download() as d:
            p.locator('#pkg-profiles button').nth(1).click()
        profile = out/'delta.json'
        d.value.save_as(profile)
        assert json.loads(profile.read_text('utf8'))['values']=={'reward.points':7}
        p.locator('#pkg-profile').set_input_files(profile)
        expect(p.locator('#pkg-profiles .pkg-row')).to_have_count(2)
        p.locator('#pkg-profiles .pkg-row').last.locator('button').first.click()
        expect(p.locator('#pkg-status')).to_contain_text('已套用 1 项')
        p.locator('#pkg-check').click()
        expect(p.locator('#pkg-approval')).to_be_visible()
        expect(p.locator('#pkg-summary')).to_contain_text('积分领取按钮')
        p.locator('#pkg-approval [value=approve]').click()
        expect(p.locator('#pkg-review-status')).to_contain_text('请填写')
        # Exercise the changes-requested route. This test does not approve a user project.
        p.locator('#pkg-scene-note').fill('测试夹具，尚未复查场景位置')
        p.locator('#pkg-param-note').fill('单次积分 2 改 7，点击后为 7')
        p.locator('#pkg-reviewer').fill('自动回归测试')
        p.screenshot(path=out/'approval.png')
        with p.expect_download() as d:
            p.locator('#pkg-approval [value=changes]').click()
        assert d.value.suggested_filename == 'workbench.changes.json'
        d.value.save_as(out/'changes.json')
        report = json.loads((out/'changes.json').read_text('utf8'))
        assert report['decision']=='changes-requested' and report['html_sha256']==hashlib.sha256(example.read_bytes()).hexdigest()
        assert len(report['runtime_nodes'])==6 and len(report['runtime_paths'])==3
        if is_demo:
            check_demo_approval(p, example.name, original)
        with zipfile.ZipFile(out/'input.zip','w') as z:
            z.writestr('渠道/第二份.html', second)
            z.write(example, '重名/'+example.name)
        p.locator('#pkg-files').set_input_files(out/'input.zip')
        expect(p.locator('#pkg-count')).to_have_text('2 个')
        expect(p.locator('#pkg-status')).to_contain_text('重名')
        p.locator('#pkg-name').fill('试玩对照')
        p.locator('#pkg-strict').check()
        p.locator('#pkg-apply').click()
        expect(p.locator('#pkg-status')).to_contain_text('已应用 2 个包',timeout=24000)
        p.screenshot(path=out/'packages.png')
        with p.expect_download(timeout=24000) as d:
            p.locator('#pkg-export').click()
        assert d.value.suggested_filename=='试玩对照.zip'
        d.value.save_as(out/'export.zip')
        with zipfile.ZipFile(out/'export.zip') as z:
            assert len(z.namelist())==2
            for i,n in enumerate(z.namelist()):
                path=out/f'output-{i}.html'
                path.write_bytes(z.read(n))
                check=ctx.new_page()
                check.goto(path.as_uri())
                check.locator('#collect').click()
                expect(check.locator('#score')).to_have_text('7')
                check.close()
        p.locator('#pkg-list .pkg-row').last.locator('button').first.click()
        expect(p.locator('#file-name')).to_have_text('第二份.html')
        expect(frame.locator('#score')).to_have_text('0')
        frame.locator('#collect').click()
        expect(frame.locator('#score')).to_have_text('7')
        if is_demo:
            check_demo_approval(p, '第二份.html', second)
            expect(frame.locator('#score')).to_have_text('7')
            assert example.read_bytes() == original
            with zipfile.ZipFile(out/'input.zip') as z:
                assert z.read('渠道/第二份.html') == second
        p.locator('#pkg-list .pkg-row').first.locator('button').last.click()
        expect(p.locator('#pkg-count')).to_have_text('1 个')
        with p.expect_download() as d:
            p.locator('#pkg-export').click()
        assert d.value.suggested_filename=='第二份.html'
        if is_demo:
            check_incomplete_bindings(p, example)
        assert not errors, errors
        browser.close()
    result={'workbench_sha256':hashlib.sha256(workbench.read_bytes()).hexdigest(), 'status':'passed',
            'observed_reward':7, 'zip_entries':2, 'approval':'changes-requested', 'page_errors':errors,
            'demo_download':is_demo, 'demo_approval_and_unbound_guard':is_demo, 'original_hash_after_switch':is_demo}
    (out/'report.json').write_text(json.dumps(result, indent=2),encoding='utf8')
    print(result)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for k in ('workbench','example','out'):
        parser.add_argument(k,type=Path)
    args=parser.parse_args()
    verify(args.workbench.resolve(),args.example.resolve(),args.out.resolve())

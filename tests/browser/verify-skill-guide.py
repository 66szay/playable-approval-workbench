"""Check the offline guide's skill downloads and its first-use exercise in desktop Chrome."""
import argparse
import tempfile
import zipfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT


def download(page, control):
    with page.expect_download() as event:
        control.click()
    return event.value


def claim_reward(page, claim):
    # A 390px window scrolls away from the sandbox to reach the parameter form.
    # Let Chrome present the cross-origin frame at its new position before the
    # real pointer click, or the outer iframe element can receive the click.
    expect(claim).to_be_visible()
    page.locator('#game-frame').scroll_into_view_if_needed()
    page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))")
    claim.click()


def run(workbench):
    skill_root = ROOT / 'src/skills'
    with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        context = browser.new_context(offline=True, viewport={'width': 390, 'height': 844})
        page = context.new_page()
        page.goto(workbench.as_uri())
        page.locator('[data-pj="empty"]').click()
        opener = page.get_by_role('button', name='使用指南')
        opener.click()
        guide = page.get_by_role('dialog', name='工作台使用指南')
        for name in ('playable-review-workbench', 'playable-parameter-shell', 'playable-workbench-dev'):
            package = download(page, guide.locator(f'a[download="{name}.zip"]'))
            assert package.suggested_filename == name + '.zip'
            with zipfile.ZipFile(package.path()) as archived:
                expected = {p.relative_to(skill_root).as_posix(): p.read_bytes().replace(b'\r\n', b'\n')
                            for p in (skill_root / name).rglob('*') if p.is_file() and '__pycache__' not in p.parts}
                if name == 'playable-workbench-dev':
                    expected[name + '/scripts/project_versions.py'] = (
                        ROOT / 'scripts/project_versions.py').read_bytes().replace(b'\r\n', b'\n')
                assert set(expected) == set(archived.namelist())
                for filename, contents in expected.items():
                    assert archived.read(filename) == contents, filename

        practice = download(page, guide.get_by_role('link', name='下载补给练习试玩'))
        game = Path(temp) / practice.suggested_filename
        practice.save_as(game)
        original = skill_root / 'playable-parameter-shell/assets/supply.html'
        assert game.read_bytes() == original.read_bytes().replace(b'\r\n', b'\n')
        page.keyboard.press('Escape')
        expect(opener).to_be_focused()
        page.locator('#file-input').set_input_files(game)
        frame = page.frame_locator('#game-frame')
        claim = frame.get_by_role('button', name='领取补给')
        claim_reward(page, claim)
        expect(frame.locator('#total')).to_have_text('2')
        page.locator('[data-work=params]').click()
        amount = page.locator('.param-item[data-path="supply.perClaim"] input[type=number]')
        amount.fill('5')
        amount.press('Tab')
        expect(page.locator('#params-status')).to_contain_text('已应用')
        claim_reward(page, claim)
        expect(frame.locator('#total')).to_have_text('7')
        saved = Path(temp) / 'adjusted.html'
        if not page.locator('#export-game').is_visible():
            page.locator('#pj-export-cmd summary').click()
        download(page, page.locator('#export-game')).save_as(saved)
        standalone = context.new_page()
        standalone.goto(saved.as_uri())
        standalone.get_by_role('button', name='领取补给').click()
        expect(standalone.locator('#total')).to_have_text('5')
        browser.close()
        print('PASS: offline skill archives, practice download, in-game edit and independent HTML')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workbench', type=Path)
    run(parser.parse_args().workbench.resolve())

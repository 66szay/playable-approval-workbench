"""Measure actual CSS animations, keyboard highlights and reduced-motion behavior offline."""
import argparse
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from review_test_support import APPROVAL_DEMO, WORKBENCH


def verify(browser, edition, reduced):
    page = browser.new_page(offline=True, viewport=dict(width=1440, height=900),
                            reduced_motion='reduce' if reduced else 'no-preference')
    page.set_default_timeout(8000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    loc = page.locator
    try:
        page.goto(edition.as_uri())
        # Record at dispatch time so a slow machine can still observe the short effects.
        page.evaluate("""() => {
          window.effects = [];
          for (const name of ['animationstart', 'transitionrun']) {
            document.addEventListener(name, e => {
              const el = e.target;
              effects.push([el.id || el.closest('button')?.id || el.dataset.work || el.localName,
                           e.animationName || e.propertyName, e.pseudoElement]);
            }, true);
          }
        }""")
        loc('#project-open').hover()
        expect(loc('#control-hint')).to_be_visible()
        loc('#location-open').click()
        expect(loc('#export-settings')).to_be_visible()
        page.wait_for_timeout(280)
        page.evaluate('window.openEffects = effects.splice(0)')
        page.keyboard.press('Escape')
        expect(loc('#export-settings')).to_be_hidden()
        page.wait_for_timeout(170)
        page.evaluate('window.closeEffects = effects.splice(0)')
        loc('#file-input').set_input_files(APPROVAL_DEMO)
        expect(loc('#pause-button')).to_be_enabled()
        first = loc('#game-frame').bounding_box()
        loc('[data-work=assets]').click()
        loc('[data-work=params]').click()
        expect(loc('#params-pane')).to_be_visible()
        info = loc('#params-pane .param-info').first
        info.hover()
        expect(loc('#control-hint')).to_contain_text('参数说明')
        info.click()
        expect(info).to_have_attribute('aria-expanded', 'true')
        info.press('Enter')
        expect(info).to_have_attribute('aria-expanded', 'false')
        assert first == loc('#game-frame').bounding_box()
        opening, closing, workspace = page.evaluate('[openEffects,closeEffects,effects]')
        if reduced:
            assert not (opening or closing or workspace), (opening, closing, workspace)
        else:
            assert any(owner == 'project-open' and action == 'translate' for owner, action, _ in opening), opening
            for items in (opening, closing):
                assert any(el == 'export-settings' and prop == 'opacity' for el, prop, _ in items), items
            assert any(name == 'ui-tab' for _, name, _ in workspace), workspace
            assert any(el == 'params-pane' and name == 'ui-reveal' for el, name, _ in workspace)
        assert not errors, errors
        print(edition.name, 'reduced' if reduced else 'animated', 'passed')
    finally:
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--dist', type=Path, default=WORKBENCH.parent)
    options = parser.parse_args()
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(channel='chrome')
        try:
            for name in ('playable-workbench.html', 'playable-workbench-lite.html'):
                for reduce in (False, True):
                    verify(chrome, (options.dist / name).resolve(), reduce)
        finally:
            chrome.close()

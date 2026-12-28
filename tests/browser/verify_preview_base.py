"""Packed Cocos games mount their archive before starting the scene in srcdoc."""
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, live_frame


# Keep both the loader's location-based directory and the module loader's
# document-based URL. They must resolve to the same offline script.
GAME = b"""<!doctype html><html><head></head><body>
<output id="status">loading</output>
<script>
function mountFiles() {
  const base=new URL('.',location.href);
  const file=new URL('./index.js',base);
  const moduleURL=new URL('index.js',document.baseURI);
  if (file.href!==moduleURL.href || !(file instanceof URL)) throw Error('wrong archive base');
  const code="document.getElementById('status').textContent='ready'";
  const blob=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
  const script=document.createElement('script');
  script.onload=()=>URL.revokeObjectURL(blob);
  script.src=blob;
  document.head.appendChild(script);
}
mountFiles();
</script></body></html>"""


def check(browser, edition):
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 900})
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.goto(edition.as_uri())
    page.locator('#file-input').set_input_files({
        'name': 'archive.html', 'mimeType': 'text/html', 'buffer': GAME,
    })
    status = page.frame_locator('#game-frame').locator('#status')
    expect(status).to_have_text('ready')
    first = live_frame(page)
    assert first.evaluate("""() => location.href === 'about:srcdoc' && self.origin === 'null'
      && new URL('.', location).href === 'https://playable.invalid/'
      && new URL('app.js', 'https://example.invalid/a/').pathname === '/a/app.js'""")
    with page.expect_event('framedetached', predicate=lambda frame: frame == first):
        page.locator('#restart-button').click()
    expect(status).to_have_text('ready')
    with page.expect_download() as saved:
        page.locator('#export-game').click()
    assert Path(saved.value.path()).read_bytes() == GAME
    assert not errors, errors
    page.close()
    print('PASS', edition.name, 'offline archive startup, restart and unchanged export')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        for edition in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
            check(browser, edition)
        browser.close()

"""Check exported annotation pixels, private controls and mixed DOM / canvas layering."""
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, annotation_image, live_frame, read_export


FORM = b"""<!doctype html><style>
body{margin:0;background:#244867}
button{position:absolute;left:15%;top:10%;width:70%;height:30%;background:#f4a019;border:0}
input,textarea,[contenteditable],[role=textbox]{position:absolute;left:15%;width:65%;height:8%;
    color:#ff0044;background:#ff0044;border:0}
input{top:48%}textarea{top:60%}[contenteditable]{top:72%}[role=textbox]{top:84%}
</style><button>Claim</button>
<input type=password value="private"><textarea>private</textarea>
<div contenteditable="true">private</div><div role="textbox">private</div>
<a href="https://example.invalid/private">Link</a>"""

MIXED = b"""<!doctype html><style>
html,body{margin:0;width:100%;height:100%;background:#19465f}
canvas{position:absolute;top:20%;left:10%;width:80%;height:57%}
#hud{position:absolute;left:35%;top:40%;width:20%;height:22%;background:#22ff51}
</style>
<canvas id="scene" width="480" height="240"></canvas><div id="hud"></div>
<script>
function paint(color){const ctx=scene.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,480,240)}
paint('#F4A019');
scene.onclick=()=>{paint('#3366FF');hud.style.background='#dd0055'};
</script>"""


def pixel(image, u, v, expected):
    rgb = image.getpixel((int(image.width * u), int(image.height * v)))
    assert max(abs(x - y) for x, y in zip(rgb, expected)) < 12, (u, v, rgb, expected)


def verify(browser, path, source):
    lite = path.stem.endswith('-lite')
    page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 920})
    page.set_default_timeout(8000)
    requests, errors = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(path.as_uri())
    page.on('request', lambda req: requests.append(req.url) if req.url.startswith('http') else None)
    find = page.locator
    find('#file-input').set_input_files({'name': 'capture.html', 'mimeType': 'text/html', 'buffer': source})
    expect(find('#pause-button')).to_be_enabled()
    game = live_frame(page)

    def note(text):
        if lite:
            find('#brush-button').click()
        find('#note-text').fill(text)
        find('#add-note').click()
        if lite:
            find('#close-note').click()

    if source == MIXED:
        expect(find('#timeline-play')).to_be_enabled()
    find('#pause-button').click()
    expect(find('#pause-label')).to_have_text('继续')
    note('original')
    if source == FORM:
        game.evaluate("""() => {
          document.querySelector('input').value='different';
          document.querySelector('textarea').value='different';
          document.querySelector('[role=textbox]').textContent='different';
          document.querySelector('[contenteditable]').textContent='different';
        }""")
        note('changed controls')
    else:
        mark = find('#timeline-marks option').last.get_attribute('value')
        assert mark
        find('#pause-button').click()
        game.locator('#scene').click(position={'x': 12, 'y': 12})
        expect(game.locator('#hud')).to_have_css('background-color', 'rgb(221, 0, 85)')
        find('#pause-button').click()
        expect(find('#pause-label')).to_have_text('继续')
        note('live')
        find('#timeline-marks').select_option(mark)
        expect(find('#timeline-screen')).to_have_attribute('data-rendered', mark)
        note('historical')
        find('#timeline-live').click()
    rows = read_export(page)['sessions'][0]['records']
    shots = {row['text']: annotation_image(row) for row in rows if row['kind'] == 'annotation'}
    original = shots['original']
    assert original.height > 232  # hover previews must never be delivered as originals
    if source == FORM:
        pixel(original, .24, .2, (244, 160, 25))
        for y in (.51, .63, .75, .87):
            pixel(original, .4, y, (36, 72, 103))
        assert original.tobytes() == shots['changed controls'].tobytes()
    else:
        for image in (original, shots['historical']):
            pixel(image, .22, .33, (244, 160, 25))
            pixel(image, .46, .52, (34, 255, 81))
        pixel(shots['live'], .22, .33, (51, 102, 255))
        pixel(shots['live'], .46, .52, (221, 0, 85))
    assert not requests and not errors, (requests, errors)
    page.close()
    print(path.name, 'private controls' if source == FORM else 'mixed historical frame', 'passed')


if __name__ == '__main__':
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(channel='chrome')
        for html in (WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')):
            for fixture in (FORM, MIXED):
                verify(chrome, html, fixture)
        chrome.close()

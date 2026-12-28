"""Shared browser helpers for offline workbench regression tests."""
import base64
import io
import json
import os
from pathlib import Path

from playwright.sync_api import expect


ROOT = Path(__file__).resolve().parents[2]
WORKBENCH = ROOT / 'distribution' / 'playable-workbench.html'
APPROVAL_DEMO = ROOT / 'examples' / 'approval-demo.html'


def native_file_context(pw, profile, **options):
    """Use only a fresh, offline profile for real File System Access writes."""
    preferences = profile / 'Default' / 'Preferences'
    preferences.parent.mkdir(parents=True)
    preferences.write_text(json.dumps({
        'profile': {'default_content_setting_values': {'file_system_write_guard': 1}}
    }), encoding='utf-8')
    # Some Chrome versions keep prompting in headless mode. Let the caller
    # explicitly select a compatible Chromium for just the native file tests.
    executable = os.environ.get('WORKBENCH_FILE_TEST_BROWSER')
    binary = {'executable_path': executable} if executable else {'channel': 'chrome'}
    ctx = pw.chromium.launch_persistent_context(
        str(profile), offline=True, accept_downloads=True, **binary, **options
    )
    print('Native file test browser:', ctx.browser.version, flush=True)
    return ctx


def live_frame(page):
    return page.locator('#game-frame').element_handle().content_frame()


def read_export(page):
    with page.expect_download() as download:
        page.locator('#export-button').click()
    return json.loads(Path(download.value.path()).read_text(encoding='utf-8-sig'))


def annotation_image(row):
    from PIL import Image
    shot = row['screenshot']
    prefix = 'data:image/jpeg;base64,'
    assert shot['dataUrl'].startswith(prefix)
    image = Image.open(io.BytesIO(base64.b64decode(shot['dataUrl'][len(prefix):], validate=True)))
    assert image.format == 'JPEG' and image.size == (shot['width'], shot['height'])
    return image.convert('RGB')


def drag_axis(page, tool, axis, dx, dy, cancel=False):
    area = page.locator(f'.rv-handle[data-tool="{tool}"][data-axis="{axis}"] .rv-hit-area')
    expect(area).to_be_visible()
    # The inspector can repaint the SVG between two browser calls.
    x, y = area.evaluate("el=>{const b=el.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]}")
    page.mouse.move(x,y)
    page.mouse.down()
    page.mouse.move(x+dx,y+dy,steps=6)
    if cancel: page.keyboard.press('Escape')
    page.mouse.up()


def native_drop(cdp, target, files):
    target.scroll_into_view_if_needed()
    box = target.bounding_box()
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    data = {'items': [], 'files': [str(path) for path in files], 'dragOperationsMask': 1}
    for event in ['dragEnter', 'dragOver', 'drop']:
        cdp.send('Input.dispatchDragEvent', {'type': event, 'x': x, 'y': y, 'data': data})

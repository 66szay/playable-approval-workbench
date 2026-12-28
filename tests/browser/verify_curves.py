"""Exercise protocol 2 curve controls and profile round trips in both offline editions."""
import argparse
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, live_frame


MOTION = [
    {'time': -4, 'value': -6, 'interpolationMode': 2, 'rightTangent': 1.5},
    {'time': 0, 'value': 2, 'leftTangent': -2, 'meta': {'label': '中点', 'weights': [0, 0.25]}},
    {'time': 8, 'value': 12, 'easingMethod': 0},
]
DEFAULTS = {
    'fx.motion': MOTION,
    'fx.opacity': [{'time': 0, 'value': 0}, {'time': 1, 'value': 1}],
    'fx.empty': [],
    'fx.locked': MOTION,
}
POINTS = '.curve-chart circle[data-index]'


def fixture():
    descriptors = [
        {'path': path, 'type': 'curve', 'default': points, 'readonly': path == 'fx.locked'}
        for path, points in DEFAULTS.items()
    ]
    source = """<!doctype html><meta charset="utf-8"><output id="sample"></output><script>
    const descriptors = DESCRIPTORS;
    const values = Object.fromEntries(descriptors.map(d => [d.path, d.default]));
    function publish() {
      document.getElementById('sample').textContent = values['fx.motion'][1].value;
      window.__PARAMS_BRIDGE__({version: 2, descriptors, values});
    }
    window.playableReviewParams = {apply(delta) {Object.assign(values, delta); publish();}};
    publish();
    </script>"""
    return source.replace('DESCRIPTORS', json.dumps(descriptors)).encode()


def edit(row, axis, value):
    field = row.locator(f'[data-curve-{axis}]')
    field.fill(str(value))
    field.press('Tab')
    expect(field).to_have_value(str(value))


def drag_middle(page, row, *, readonly=False):
    chart = row.locator('.curve-chart')
    chart.scroll_into_view_if_needed()
    middle = chart.locator('circle[data-index="1"]')
    coords = 'point => [point.cx.baseVal.value, point.cy.baseVal.value]'
    before = middle.evaluate(coords)
    box = middle.bounding_box()
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 24, y - 14, steps=6)
    page.mouse.up()
    after = middle.evaluate(coords)
    if readonly:
        assert after == before, (before, after)
    else:
        assert after[0] > before[0] and after[1] < before[1], (before, after)


def verify(page, path):
    page.goto(path.resolve().as_uri())
    page.locator('[data-pj=empty]').click()
    page.locator('[data-work=params]').click()
    page.locator('#file-input').set_input_files({
        'name': 'curves.html', 'mimeType': 'text/html', 'buffer': fixture(),
    })
    expect(page.locator('#params-fields .curve-control')).to_have_count(len(DEFAULTS))
    rows = {key: page.locator(f'.param-item[data-path="{key}"]') for key in DEFAULTS}
    motion, opacity = rows['fx.motion'], rows['fx.opacity']
    empty, locked = rows['fx.empty'], rows['fx.locked']
    for key, row in rows.items():
        expect(row.locator('.curve-chart')).to_be_visible()
        expect(row.locator(POINTS)).to_have_count(len(DEFAULTS[key]))
        expect(row.locator('.curve-presets')).to_be_hidden()
        expect(row.locator('.param-json')).to_be_hidden()
    line, reference = motion.locator('.curve-line'), motion.locator('.curve-ref')
    assert 'C' in line.get_attribute('d') and line.get_attribute('d') == reference.get_attribute('d')
    game = live_frame(page)
    assert game.evaluate('values') == DEFAULTS
    modified = page.locator('#params-modified')

    # Read-only charts must ignore pointer input as well as disabling form controls.
    expect(locked.locator('.param-default')).to_have_count(0)
    for selector in ('[data-add]', '[data-remove]', '[data-curve-time]', '[data-curve-value]'):
        expect(locked.locator(selector)).to_be_disabled()
    locked.locator('[data-raw]').click()
    expect(locked.locator('.param-json')).to_be_disabled()
    locked.locator('[data-raw]').click()
    drag_middle(page, locked, readonly=True)
    expect(modified).to_have_text('已修改 0')
    assert game.evaluate('values') == DEFAULTS

    # The time and value axes use the game's units, including negative coordinates.
    motion.locator('circle[data-index="0"]').click()
    expect(motion.locator('[data-curve-time]')).to_have_value('-4')
    expect(motion.locator('[data-curve-value]')).to_have_value('-6')
    edit(motion, 'time', -5.5)
    edit(motion, 'value', -7.25)
    motion.locator('circle[data-index="2"]').click()
    edit(motion, 'time', 10)
    edit(motion, 'value', 14)
    drag_middle(page, motion)
    time = float(motion.locator('[data-curve-time]').input_value())
    value = float(motion.locator('[data-curve-value]').input_value())
    assert 0 < time < 10 and 2 < value < 14, (time, value)
    edited = [
        dict(MOTION[0], time=-5.5, value=-7.25),
        dict(MOTION[1], time=time, value=value),
        dict(MOTION[2], time=10, value=14),
    ]
    game.wait_for_function("v => Number(document.querySelector('#sample').textContent) === v", arg=value)
    assert game.evaluate('values') == {**DEFAULTS, 'fx.motion': edited}
    assert line.get_attribute('d') != reference.get_attribute('d')

    motion.locator('[data-add]').click()
    expect(motion.locator(POINTS)).to_have_count(4)
    game.wait_for_function("values['fx.motion'].length === 4")
    motion.locator('[data-remove]').click()
    expect(motion.locator(POINTS)).to_have_count(3)
    game.wait_for_function("values['fx.motion'].length === 3")
    assert game.evaluate("values['fx.motion']") == edited

    empty.locator('[data-add]').click()
    expect(empty.locator(POINTS)).to_have_count(1)
    edit(empty, 'time', 3.5)
    edit(empty, 'value', -9)
    empty.locator('[data-raw]').click()
    raw = empty.locator('.param-json')
    assert json.loads(raw.input_value()) == [{'time': 3.5, 'value': -9}]
    raw.fill('[{"time": 3.5}]')
    raw.press('Tab')
    expect(empty.locator('.param-error')).to_be_visible()
    expect(empty.locator(POINTS)).to_have_count(1)
    empty.locator('[data-raw]').click()

    opacity.locator('.curve-chart').dblclick()
    expect(opacity.locator(POINTS)).to_have_count(3)
    game.wait_for_function("values['fx.opacity'].length === 3")
    opacity.locator('[data-remove]').click()
    expect(opacity.locator(POINTS)).to_have_count(2)
    opacity.locator('circle[data-index="1"]').click()
    edit(opacity, 'value', 0.75)
    expect(modified).to_have_text('已修改 3')
    tuned = {
        'fx.motion': edited,
        'fx.opacity': [{'time': 0, 'value': 0}, {'time': 1, 'value': 0.75}],
        'fx.empty': [{'time': 3.5, 'value': -9}],
    }
    with page.expect_download() as download:
        page.locator('#params-export').click()
    profile = download.value.path().read_bytes()
    result = json.loads(profile)
    assert result['format'] == 'html-shell-profile'
    assert result['字段类型'] == {key: 'curve' for key in tuned}
    assert result['values'] == tuned, result

    motion.locator('.param-default').click()
    expect(modified).to_have_text('已修改 2')
    assert line.get_attribute('d') == reference.get_attribute('d')
    assert game.evaluate('values') == {**DEFAULTS, **tuned, 'fx.motion': MOTION}
    empty.locator('.param-default').click()
    expect(empty.locator(POINTS)).to_have_count(0)
    expect(modified).to_have_text('已修改 1')
    page.locator('#params-file').set_input_files({
        'name': 'curves.json', 'mimeType': 'application/json', 'buffer': profile,
    })
    expect(modified).to_have_text('已修改 3')
    expect(empty.locator(POINTS)).to_have_count(1)
    assert game.evaluate('values') == {**DEFAULTS, **tuned}
    page.locator('#params-defaults').click()
    expect(modified).to_have_text('已修改 0')
    assert game.evaluate('values') == DEFAULTS
    for width in (320, 390, 1024, 1440):
        page.set_viewport_size({'width': width, 'height': 900})
        assert page.locator('#params-pane').evaluate('el => el.scrollWidth <= el.clientWidth + 1'), width


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('html', type=Path, nargs='*',
                        default=[WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')])
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome')
        for html in args.html:
            page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 960})
            page.set_default_timeout(8000)
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            verify(page, html)
            assert not errors, errors
            page.close()
            print('PASS', html.name, 'curve edits, drag, defaults and profile round trip')
        browser.close()

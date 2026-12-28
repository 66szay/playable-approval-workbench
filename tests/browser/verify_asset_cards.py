"""Check typed, searchable asset cards and native GLB drag-and-drop in both editions."""
import base64
import hashlib
import io
import json
from pathlib import Path
import struct
import tempfile
import wave

from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, native_drop


def model(color):
    raw = (Path(__file__).parent / 'fixtures/triangle.glb').read_bytes()
    end = 20 + struct.unpack_from('<I', raw, 12)[0]
    doc = json.loads(raw[20:end])
    doc.pop('animations', None)
    doc['materials'][0]['pbrMetallicRoughness']['baseColorFactor'] = color
    text = json.dumps(doc).encode()
    text += b' ' * (-len(text) % 4)
    size = 20 + len(text) + len(raw) - end
    return struct.pack('<4sIII4s', b'glTF', 2, size, len(text), b'JSON') + text + raw[end:]


def silence(frames):
    data = io.BytesIO()
    with wave.open(data, 'wb') as out:
        out.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        out.writeframes(bytes(frames * 2))
    return data.getvalue()


def sample():
    data, names, rows = {}, {}, []
    png = base64.b64decode(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    )
    for key, label, mime, raw in [
        ('marker', '三角标记', 'model/gltf-binary', model([1, 0, 0, 1])),
        ('badge', '徽章', 'image/png', png),
        ('quiet', '静音片段', 'audio/wav', silence(128)),
    ]:
        slot = hashlib.sha256(mime.encode() + b'\0' + raw).hexdigest()
        names[key] = slot
        data[slot] = 'data:' + mime + ';base64,' + base64.b64encode(raw).decode()
        rows.append(dict(id=key, name=label, mime=mime, slot=slot, bytes=len(raw),
                         sha256=hashlib.sha256(raw).hexdigest(), usedBy=['测试层/' + label]))
    manifest = json.dumps(dict(format='playable-assets', version=1, engine='html', assets=rows))
    text = ('<!doctype html><meta charset="utf-8">'
            '<script id="pc-playable-assets" type="application/json">' + manifest + '</script>'
            '<script>{const data=' + json.dumps(data) + ';const names=' + json.dumps(names) +
            ';globalThis.PLAYABLE_ASSETS=Object.freeze(Object.fromEntries(Object.entries(names)'
            '.map(([name,key])=>[name,data[key]])));}</script><div>Test</div>')
    return dict(name='components.html', mimeType='text/html', buffer=text.encode())


def exercise(page, path, tmp):
    page.goto(path.as_uri())
    loc = page.locator
    if loc('[data-pj=empty]').is_visible():
        loc('[data-pj=empty]').click()
    loc('#file-input').set_input_files(sample())
    loc('[data-work=assets]').click()
    for group, count in [('model', '1 个'), ('image', '1 张'), ('audio', '1 个')]:
        expect(loc('#group-' + group + '>summary span')).to_have_text(count)
        if not loc('#group-' + group).evaluate('e=>e.open'):
            loc('#group-' + group + '>summary').click()
    expect(loc('#group-image [data-asset-id=badge]')).to_have_count(1)
    expect(loc('#group-image .asset-thumb img')).to_have_js_property('naturalWidth', 1)
    expect(loc('#group-audio [data-asset-id=quiet]')).to_have_count(1)
    card = loc('.model-card[data-asset-id=marker]')
    loc('#model-search').fill('测试层')
    expect(card).to_contain_text('三角标记')
    thumb = card.locator('.model-open img')
    expect(thumb).to_be_visible(timeout=15000)
    original = thumb.get_attribute('src')
    replacement = tmp / 'new.glb'
    replacement.write_bytes(model([0, 0, 1, 1]))
    native_drop(page.context.new_cdp_session(page), thumb, [replacement])
    expect(card.locator('[data-asset-action=restore]')).to_be_visible()
    expect(thumb).to_be_visible(timeout=15000)
    assert thumb.get_attribute('src') != original
    card.locator('[data-asset-action=preview]').click()
    expect(loc('.model-viewer')).to_have_attribute('data-state', 'ready', timeout=15000)
    loc('.model-viewer [data-mode=wire]').click()
    loc('.model-viewer [data-close]').click()
    if path == WORKBENCH:
        with page.expect_download() as download:
            card.locator('[data-asset-action=save]').click()
        assert Path(download.value.path()).read_bytes() == replacement.read_bytes()
    card.locator('[data-asset-action=restore]').click()
    expect(thumb).to_be_visible(timeout=15000)
    assert thumb.get_attribute('src') == original
    expect(loc('#asset-apply')).to_be_disabled()
    audio = loc('#group-audio [data-asset-id=quiet]')
    with page.expect_file_chooser() as chooser:
        audio.locator('[data-asset-action=replace]').click()
    chooser.value.set_files(dict(name='quiet.wav', mimeType='audio/wav', buffer=silence(512)))
    expect(loc('#asset-apply')).to_be_enabled()
    audio.locator('[data-asset-action=restore]').click()
    expect(loc('#asset-apply')).to_be_disabled()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        for path in [WORKBENCH, WORKBENCH.with_name('playable-workbench-lite.html')]:
            errors = []
            page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 920})
            page.on('pageerror', lambda e: errors.append(str(e)))
            exercise(page, path, Path(tmp))
            assert not errors, errors
            page.close()
            print(path.name, 'passed')
        browser.close()

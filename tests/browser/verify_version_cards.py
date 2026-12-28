"""Exercise thumbnail capture, portable sharing and version actions on both editions."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import uuid
import zipfile

from playwright.sync_api import expect, sync_playwright
from verify_projects import LITE, WORKBENCH, ProjectBrowser, act, download, files, visit, wait


def verify(browser, path, out):
    label = 'lite' if path == LITE else 'full'
    errors = []
    ctx = browser.new_context(viewport={'width': 1440, 'height': 960})
    page = visit(ctx, path, errors)
    find = page.locator
    page.on('dialog', lambda dialog: (errors.append(dialog.message), dialog.dismiss()))

    def select(title):
        find('.pj-version-name').filter(has_text=title).click()
        wait(page)

    def history():
        expect(find('#pause-button')).to_be_enabled()
        find('#pj-switch').click()
        image = find('.pj-version[aria-current] img')
        expect(image).to_be_visible(timeout=12000)
        expect(find('.pj-version[aria-current]')).to_contain_text('预览中')
        assert image.evaluate('async img => { await img.decode(); return img.naturalHeight > 0; }')

    try:
        act(page, 'example')
        history()
        expect(find('.pj-version')).to_have_count(4)
        # Offline, never load another version in the current player to make a cover.
        expect(find('.pj-thumbnail img:visible')).to_have_count(1)
        expect(find('.pj-thumbnail-fallback:visible')).to_have_text(['待预览'] * 3)
        expect(find('.pj-version-status code')).to_have_text(['#0001', '#0002', '#0003', '#0004'])
        expect(find('.pj-version-parent')).to_have_text([
            '起始版本 · 主线 · 1 包', '源自 #0001 · 主线 · 2 包',
            '源自 #0002 · 主线 · 1 包', '源自 #0002 · 开局试验 · 1 包',
        ])
        expect(find('.pj-connections path')).to_have_count(3)
        expect(find('.pj-fork-path')).to_have_count(1)
        if out:
            page.screenshot(path=out / f'offline-{label}.png')
        for title in ('v1 初始玩法', 'v2 两档奖励', '试验 · 开局送分'):
            select(title)
            act(page, 'preview')
            history()
        expect(find('.pj-thumbnail img:visible')).to_have_count(4)
        selected = find('.pj-version[aria-current]')
        expect(selected).to_contain_text('最新')
        expect(selected.locator('.pj-version-summary')).to_contain_text('开局赠送 20 分')
        names = find('.pj-version-name').all_text_contents()
        act(page, 'star', 1)
        act(page, 'star', 3)
        act(page, 'star-filter')
        expect(find('.pj-version-name:visible')).to_have_text([names[1], names[3]])
        expect(find('.pj-connections path')).to_have_count(1)
        expect(find('.pj-fork-path')).to_have_count(1)
        find('#pj-query').fill('主线')
        expect(find('.pj-version-name:visible')).to_have_text([names[1]])
        expect(find('.pj-connections path')).to_have_count(0)
        act(page, 'star-filter')
        expect(find('.pj-version-name:visible')).to_have_text(names[:3])
        expect(find('.pj-connections path')).to_have_count(2)
        find('#pj-query').fill('')
        expect(find('.pj-version-name:visible')).to_have_text(names)
        act(page, 'star', 1)
        act(page, 'describe')
        find('#pj-version-title').fill('试验 · 开局赠送 20 分')
        act(page, 'update-description')
        expect(selected).to_contain_text('试验 · 开局赠送 20 分')
        act(page, 'settings')
        act(page, 'leave')
        act(page, 'resume')
        history()
        expect(find('.pj-star[aria-pressed=true]')).to_have_count(1)
        expect(selected).to_contain_text('试验 · 开局赠送 20 分')
        for width in (870, 540, 1440):
            page.set_viewport_size({'width': width, 'height': 960})
            page.wait_for_function("""() => {
                const pane = document.querySelector('.pj-scroll').getBoundingClientRect();
                const actions = document.querySelector('.pj-version-actions').getBoundingClientRect();
                return actions.left >= pane.left - 1 && actions.right <= pane.right + 1
                    && actions.bottom <= pane.bottom + 1;
            }""")
            assert page.evaluate("""() =>
              [...document.querySelectorAll('#pj-page, .pj-index, .pj-details, .pj-version-card')]
                .every(el => el.scrollWidth <= el.clientWidth + 1)
            """)
        if out:
            page.screenshot(path=out / f'versions-{label}.png')
        share = download(page, lambda: act(page, 'share-version'))
        with zipfile.ZipFile(io.BytesIO(share)) as archive:
            manifest = json.loads(archive.read('project.json'))
            assert not (manifest['records'] or manifest['drafts'] or manifest['deliveries'])
            assert len(manifest['versions']) == 1
            version = manifest['versions'][0]
            assert not version['parentId']
            assert not version.get('starred')
            assert '开局赠送 20 分' in version['note']
            digest = version['packages'][0]['sha256']
            assert set(manifest['thumbnails']) == {digest}
            assert set(archive.namelist()) == {'project.json', 'project.sha256', 'objects/' + digest}
            html = archive.read('objects/' + digest)
            assert hashlib.sha256(html).hexdigest() == digest
        assert html == download(page, lambda: act(page, 'export-version'))
        select('v2 两档奖励')
        bundle = download(page, lambda: act(page, 'export-version'))
        with zipfile.ZipFile(io.BytesIO(bundle)) as archive:
            assert set(archive.namelist()) == {'标准版.html', '快速版.html'}
        find('.pj-version-actions [data-pj=fork]').click()
        act(page, 'commit-version')
        expect(find('.pj-version')).to_have_count(5)
        expect(selected).to_contain_text('分支起点 · v2 两档奖励')
        expect(selected.locator('img')).to_be_visible()
        act(page, 'settings')
        act(page, 'leave')
        act(page, 'open')
        files(page, '#pj-archive', {
            'name': '单版分享.playproj.zip', 'mimeType': 'application/zip', 'buffer': share,
        })
        act(page, 'unpack')
        history()
        expect(find('.pj-version')).to_have_count(1)
        assert selected.locator('img').get_attribute('src') == manifest['thumbnails'][digest]

        # Older manifests may contain a decodable JPEG of the loading screen.
        # Launching that original offline should replace it in the saved project.
        black = page.evaluate("""() => {
            const c = document.createElement('canvas');
            const g = c.getContext('2d');
            g.fillStyle = '#111216';
            g.fillRect(0, 0, c.width, c.height);
            g.fillStyle = '#21222a';
            g.fillRect(0, 0, 6, 6);
            return c.toDataURL('image/jpeg');
        }""")
        manifest.update(id=str(uuid.uuid4()), name='恢复旧预览图', thumbnails={digest: black})
        damaged = io.BytesIO()
        raw = json.dumps(manifest).encode()
        with zipfile.ZipFile(damaged, 'w') as archive:
            archive.writestr('project.json', raw)
            archive.writestr('project.sha256', hashlib.sha256(raw).hexdigest())
            archive.writestr('objects/' + digest, html)
        act(page, 'settings')
        act(page, 'leave')
        act(page, 'open')
        files(page, '#pj-archive', {
            'name': '旧预览图.playproj.zip', 'mimeType': 'application/zip', 'buffer': damaged.getvalue(),
        })
        act(page, 'unpack')
        history()
        repaired = selected.locator('img').get_attribute('src')
        assert repaired and repaired != black
        with zipfile.ZipFile(io.BytesIO(download(page, lambda: act(page, 'share-version')))) as archive:
            assert json.loads(archive.read('project.json'))['thumbnails'][digest] == repaired
            assert archive.read('objects/' + digest) == html
        assert not errors, errors
        print(label, 'passed previews, layout, HTML/ZIP exports, Fork, isolated share and reimport', flush=True)
    finally:
        ctx.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw, ProjectBrowser(pw) as browser:
        for edition in (WORKBENCH, LITE):
            verify(browser, edition, args.out)

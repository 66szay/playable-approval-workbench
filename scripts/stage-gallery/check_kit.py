"""Exercise every link from the gallery and verify every file in the ZIP."""
from pathlib import Path
import json
from urllib.parse import unquote
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

from inputs import HERE, KIT, GAMES, RELEASE, digest, source, verified
from verify import assert_state, rv, door


def files(kit):
    games = {}
    for code, (name, _, main, _, _) in GAMES.items():
        info, items, payloads = source(code)
        for path, data in payloads.items():
            assert data == (kit / name / path).read_bytes(), path
        for edition in ['full', 'lite']:
            report = verified(code, edition, info)
            if edition == 'full':
                for item in items:
                    pic = f'{code}-full-{item["id"]}.png'
                    assert report['pictures'][pic] == digest((kit / '画面' / pic).read_bytes()), pic
        games[code] = {'file': main.name, 'sha256': info['mainHash'], 'zipSha256': info['zipHash']}
    for path in ['playable-workbench.html', 'playable-workbench-lite.html', 'release.json']:
        assert (kit / path).read_bytes() == (RELEASE / path).read_bytes(), path
    archive = kit.with_suffix('.zip')
    with ZipFile(archive) as z:
        paths = {f.relative_to(kit.parent).as_posix():f for f in kit.rglob('*') if f.is_file()}
        assert sorted(paths) == sorted(z.namelist())
        for path, file in paths.items():
            assert z.read(path) == file.read_bytes(), path
    return dict(games=games, size=archive.stat().st_size, sha256=digest(archive.read_bytes()))


def check(kit=KIT):
    info, summary, errors = files(kit), {}, []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', args=['--enable-unsafe-swiftshader'])
        ctx = browser.new_context(offline=True, viewport={'width': 390, 'height': 844})
        ctx.on('weberror', lambda e: errors.append(str(e.error)[:250]))
        page = ctx.new_page()
        page.goto((kit / '开始验收.html').as_uri())
        for width in [390, 1280]:
            page.set_viewport_size({'width':width, 'height':880})
            page.wait_for_function("Array.from(document.images).every(i=>i.complete&&i.naturalWidth>0)")
            assert page.evaluate('document.body.scrollWidth<=innerWidth')
            page.screenshot(path=HERE / f'开始验收-{width}.png', full_page=True)
        total = sum(len(data[4]) for data in GAMES.values())
        assert page.locator('.cards a').count() == total
        actions = []
        for a in page.locator('nav a').all():
            with ctx.expect_page() as result:
                a.click()
            p = result.value
            p.locator('#file-input').wait_for(state='attached')
            assert p.url == (kit / a.get_attribute('href')).as_uri()
            actions.append(p.url.split('/')[-1])
            p.close()
        assert actions == ['playable-workbench.html', 'playable-workbench-lite.html']
        for code, (name, _, main, _, stages) in GAMES.items():
            section = page.locator(f'section.{code}')
            assert section.get_attribute('data-sha256') == info['games'][code]['sha256']
            anchors = section.locator('a').all()
            assert len(anchors) == len(stages) + 1
            for expected, a in zip(['', *stages], anchors):
                href = unquote(a.get_attribute('href'))
                path = f'{name}/stage-previews/{expected}.stage.html' if expected else f'{name}/{main.name}'
                assert href == path
                if expected:
                    img = f'{code}-full-{expected}.png'
                    assert a.locator('img').get_attribute('src') == f'画面/{img}?v={digest((kit / "画面" / img).read_bytes())[:12]}'
                with ctx.expect_page() as result:
                    a.click()
                p = result.value
                if expected:
                    p.wait_for_url('**/*html#playable-stage=' + expected)
                assert unquote(p.url.split('#')[0]) == unquote((kit / name / main.name).as_uri())
                read = rv if code == 'rv' else door
                p.wait_for_function('() => (' + read + ')()?.id === ' + json.dumps(expected), timeout=60000)
                state = p.evaluate(read)
                assert_state(code, expected, state)
                summary[href] = state['id']
                p.close()
                print(href, expected, flush=True)
        browser.close()
    assert len(summary) == total + len(GAMES) and not errors, errors
    assert files(kit) == info, '点击验收期间产物已经变化'
    return dict(**info, links=summary, actions=actions, verified=True)


if __name__ == '__main__':
    result = check()
    (HERE / 'kit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),'utf-8')
    print('Stage gallery and both workbench links verified.', result['sha256'])

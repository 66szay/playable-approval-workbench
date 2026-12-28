"""Reopen an old project whose automatic scanner registered a stage shortcut."""
import hashlib
import json
from urllib.parse import quote

from playwright.sync_api import expect, sync_playwright
from review_test_support import live_frame
from verify_projects import LITE, WORKBENCH, ProjectBrowser, act, visit, wait
from verify_stage_previews import GAME


def shortcut(name, stage):
    href = f'../{quote(name)}#playable-stage={stage}'
    return (
        '<!doctype html><meta charset="utf-8"><meta name="playable-stage-link" content="1">'
        f'<title>阶段预览</title><a href="{href}">进入</a>'
        f'<script>location.replace("{href}")</script>'
    ).encode()


def seed_legacy_versions(manifest):
    # Write the old manifest directly. New importers should never register shortcuts.
    doc = json.loads(manifest.read_bytes())
    starter, = doc['versions']
    template, = starter['packages']

    def add(title, path, data):
        seq = len(doc['versions']) + 1
        digest = hashlib.sha256(data).hexdigest()
        (manifest.parent / 'objects' / digest).write_bytes(data)
        item = dict(template, id=f'pkg{seq}', name=path.split('/')[-1], paths=[path],
                    sha256=digest, size=len(data))
        doc['versions'].append(dict(starter, id=f'v{seq}', seq=seq, title=title,
                                    kind='detected', packages=[item]))
        doc['current'] = item['id']
        return item['id']

    add('早期版', 'build/房车.html', GAME.replace(b'? 9', b'? 2'))
    target = add('新版', 'build/房车.html', GAME)
    add('异目录同名版', 'other/房车.html', GAME.replace(b'? 9', b'? 3'))
    add('缺失目标', 'build/stage-previews/repair.stage.html', shortcut('丢失.html', 'repair'))
    add('旅行快捷入口', 'build/stage-previews/travel.stage.html', shortcut('房车.html', 'travel'))
    doc['generation'] += 1
    manifest.write_text(json.dumps(doc, ensure_ascii=False), encoding='utf-8')
    return doc['versions'], target


def check(browser, edition):
    errors, navigations = [], []

    def track_request(req):
        if req.is_navigation_request() and req.url.startswith('https://playable.invalid/'):
            navigations.append(req.url)

    ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
    try:
        page = visit(ctx, edition, errors)
        page.on('request', track_request)
        find = page.locator
        act(page, 'new')
        find('#pj-name').fill('旧阶段工程')
        act(page, 'create')
        find('#pj-switch').click()
        act(page, 'settings')
        act(page, 'leave')
        manifest = ctx.projects / '旧阶段工程/.workbench/project.json'
        versions, target = seed_legacy_versions(manifest)
        # A restored backup starts with only the manifest and objects.
        # The new entry must contain the full game before the first scan.
        index = manifest.parents[1] / 'index.html'
        index.unlink()
        act(page, 'resume')
        game = page.frame_locator('#game-frame')
        state = game.locator('#state')
        expect(state).to_have_text('travel 9')
        assert index.read_bytes() == GAME
        expect(find('#pj-base')).to_contain_text('新版')
        expect(find('#scene-label')).to_have_text('公路旅行')
        game.locator('#play').click()
        expect(state).to_have_text('travel 10')
        find('#restart-button').click()
        expect(state).to_have_text('travel 9')
        find('#scene-switch').click()
        find('#stage-list [data-stage=repair]').click()
        expect(state).to_have_text('repair 0')
        game.locator('#play').click()
        expect(state).to_have_text('repair 1')

        before = live_frame(page)
        find('#pj-switch').click()
        find('.pj-version-name').filter(has_text='缺失目标').click()
        wait(page)
        act(page, 'preview')
        expect(find('#pj-message')).to_contain_text('阶段')
        assert not before.is_detached()
        expect(state).to_have_text('repair 1')
        find('.pj-version-name').filter(has_text='旅行快捷入口').click()
        wait(page)
        act(page, 'preview')
        expect(state).to_have_text('travel 9')
        doc = json.loads(manifest.read_bytes())
        assert doc['current'] == target
        assert doc['versions'] == versions
        assert not errors, errors
    finally:
        ctx.close()
        assert not navigations, navigations
    print('PASS', edition.name, 'legacy stage shortcut recovery')


if __name__ == '__main__':
    with sync_playwright() as pw, ProjectBrowser(pw) as browser:
        for workbench in (WORKBENCH, LITE):
            check(browser, workbench)

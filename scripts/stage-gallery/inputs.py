"""Bind screenshots and the offline gallery to the current game and workbench bytes."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
# Use the installed review release for this kit. Development builds can update
# distribution/ while the two browser checks are still running.
RELEASE = Path(os.getenv('STAGE_WORKBENCH_HOME', ROOT / 'artifacts/试玩工作台-HTML协同版-阶段预览版'))
if not RELEASE.is_dir():
    RELEASE = ROOT / 'distribution'
HERE = ROOT / 'evidence/stage-previews'
HERE.mkdir(parents=True, exist_ok=True)
KIT = ROOT / 'artifacts/游戏阶段验收-20261221'
DOOR = Path(os.getenv('D2_PROJECT', ROOT.parent / 'YC-破门换枪'))
RV = Path(os.getenv('RV_PROJECT', ROOT.parent / '休闲试玩开发管线/projects/hope-rv-trip-cocos'))
DOOR_PHASES = {'breach':0, 'repair':1, 'weapon':2, 'drone':4, 'district':4,
               'rescue':6, 'medicine':7, 'radio':8, 'rally':9, 'boss':10, 'swipe':11, 'ward':12}
door_main = DOOR / 'build/html-preview/破门换枪护送医生-D2.html'
# 与游戏同步前仍可复验五阶段历史版。新清单必须齐备，不能按 ZIP 内已有文件推算缺失项。
def has_ward():
    if not door_main.exists():
        return False
    with door_main.open('rb') as stream:
        block = re.search(rb'id="playable-stages">(.*?)</script>', stream.read(65536), re.S)
    return bool(block and len(json.loads(block[1]).get('stages', [])) > 5)


extended = has_ward()
GAMES = {
    'rv': ('房车旅行', '白天', RV / 'dist/房车旅行-白天-阶段预览.html',
           RV / 'evidence/stage-previews/房车旅行-白天-阶段预览.zip', ['repair', 'travel']),
    'door': ('破门换枪护送医生', '街区 · 医院开诊' if extended else 'D2 · 街区版', door_main,
             DOOR / 'build/验收/破门D2阶段/破门换枪护送医生-D2-阶段预览.zip',
             list(DOOR_PHASES) if extended else list(DOOR_PHASES)[:5]),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def source(project):
    name, revision, main, archive, keys = GAMES[project]
    data = archive.read_bytes()
    with ZipFile(io.BytesIO(data)) as z:
        paths = [main.name] + [f'stage-previews/{key}.stage.html' for key in keys]
        if sorted(z.namelist()) != sorted(paths):
            raise ValueError(f'{archive} 阶段文件缺失或清单变更，请检查入口')
        files = {key: z.read(key) for key in paths}
        for key, payload in files.items():
            if payload != (main.parent / key).read_bytes():
                raise ValueError(f'{archive} 与当前构建中的 {key} 不符，已中止以避免混用版本')
    master = files[main.name]
    block = re.search(rb'id="playable-stages">(.*?)</script>', master[:65536], re.S)
    manifest = json.loads(block[1]) if block else {}
    if manifest.get('version') != 1 or [s['id'] for s in manifest.get('stages', [])] != keys:
        raise ValueError(f'{main} 游戏阶段与检查项不一致')
    info = {'project': project, 'file': str(archive), 'zipHash': digest(data),
            'main': str(main), 'mainHash': digest(master)}
    return info, manifest['stages'], files


def bench(edition):
    name = 'playable-workbench' + ('-lite' if edition == 'lite' else '') + '.html'
    return RELEASE / name


def verified(project, edition, info):
    label = f'{project}-{edition}'
    report = json.loads((HERE / f'{label}.json').read_bytes())
    if not report.get('passed') or report['sha256'] != digest(bench(edition).read_bytes()) or any(
            report.get(k) != v for k, v in info.items()):
        raise ValueError(f'{label} 实测版本不符')
    expected = {label + '-' + key + '.png' for key in ['full', *GAMES[project][4]]}
    if set(report.get('pictures', {})) != expected:
        raise ValueError(f'{label} 实测缺图')
    for name, sha in report['pictures'].items():
        if digest((HERE / name).read_bytes()) != sha:
            raise ValueError(f'{label} 图片与实测不符 · {name}')
    return report

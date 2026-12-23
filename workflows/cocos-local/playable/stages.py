"""Embed the official playable-html stage manifest in the single master entry."""
import json
import re

START = '<!--playable-stages:start-->'
END = '<!--playable-stages:end-->'
KEY = re.compile(r'[a-z][a-z0-9_-]{0,47}')
BOOT = """<script>(()=>{const m=JSON.parse(document.getElementById("playable-stages").textContent);
const id=window.__PLAYABLE_STAGE__??new URLSearchParams(location.hash.slice(1)).get("playable-stage")??m.defaultStage;
window.__PLAYABLE_STAGE__=m.stages.some(s=>s.id===id)?id:"";})();</script>"""


def validate(manifest):
    rows = manifest.get('stages') if isinstance(manifest, dict) else None
    if not isinstance(rows, list) or not 2 <= len(rows) <= 32:
        raise ValueError('stages 需要 2 至 32 个可玩阶段')
    if type(manifest.get('version')) is not int or manifest['version'] != 1:
        raise ValueError('阶段清单版本必须为 1')
    stages, ids, names = [], set(), set()
    for index, row in enumerate(rows, 1):
        if not isinstance(row, dict):
            raise ValueError(f'阶段 {index} 需要对象')
        key = row.get('id')
        if not isinstance(key, str) or not KEY.fullmatch(key) or key in ids:
            raise ValueError(f'阶段 {index} 的 id 无效或重复')
        # Reserved Windows device names cannot even be used with an extension.
        if re.fullmatch(r'con|prn|aux|nul|(?:com|lpt)[1-9]', key):
            raise ValueError(f'阶段 {index} 的 id 不能用作文件名')
        name, description = row.get('name'), row.get('description', '')
        if not isinstance(name, str) or not name.strip() or len(name.strip().encode('utf-16-le')) > 96:
            raise ValueError(f'阶段 {index} 需要 1 至 48 字的名称')
        if not isinstance(description, str) or len(description.strip().encode('utf-16-le')) > 320:
            raise ValueError(f'阶段 {index} 的说明最多 160 字')
        if name.strip() in names:
            raise ValueError(f'阶段 {index} 的名称重复')
        names.add(name.strip())
        ids.add(key)
        stages.append(dict(id=key, name=name.strip(), description=description.strip()))
    return dict(version=1, stages=stages)


def render(source, manifest, default=None):
    """Return a self-contained preview. Never run scripts from the supplied game."""
    if source.count(START) != source.count(END) or source.count(START) > 1:
        raise ValueError('阶段引导标记不完整或重复')
    if START in source:
        before, _, rest = source.partition(START)
        block, _, after = rest.partition(END)
        if not block.startswith('<script type="application/json" id="playable-stages">') or END in before:
            raise ValueError('未知阶段引导标记')
        source = before + after
    if re.search(r'<script\b[^>]*\bid\s*=\s*["\']?playable-stages\b', source[:65536], re.I):
        raise ValueError('已含非本工具生成的阶段声明，请从原始 HTML 构建')
    head = re.search(r'<head(?:\s[^>]*)?>', source[:65536], re.I)
    if not head or re.search(r'<(?:script|body)\b', source[:head.start()], re.I):
        raise ValueError('需要包含显式 head 且脚本在 head 之后的 HTML')
    # Keep UTF-8 detectable before the stage list, even on a file: URL.
    charset = re.match(r'\s*<meta\b[^>]*charset\s*=[^>]*>', source[head.end():head.end()+1024], re.I)
    at = head.end() + (charset.end() if charset else 0)
    if not charset:
        source = source[:at] + '<meta charset="utf-8">' + source[at:]
        at += len('<meta charset="utf-8">')
    config = dict(manifest, defaultStage=default) if default else manifest
    data = json.dumps(config, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
    block = (START + '<script type="application/json" id="playable-stages">' + data + '</script>'
             + BOOT + END)
    return (source[:at] + block + source[at:]).encode('utf-8')

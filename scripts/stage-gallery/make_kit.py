"""Render the offline kit only from verified, byte-identical packages."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from html import escape
import shutil
from urllib.parse import quote

from inputs import GAMES, HERE, RELEASE, digest, source, verified


def gallery(sections):
    return """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>游戏阶段验收 · 房车旅行与破门换枪</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f6f9;color:#14273c;font:14px/1.6 "Microsoft YaHei UI",sans-serif}main{width:min(1180px,93%);margin:auto;padding:36px 0 32px}
.top,header,.actions{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.top{margin-bottom:24px}
h1,h2,h3,p{margin:0}h1{font-size:30px;letter-spacing:.035em}h2{font-size:21px;line-height:1.6}h3{font-size:17px}p{color:#516175}.top p{margin-top:5px}a{text-decoration:none;color:#154eb4}a:focus-visible{outline:3px solid #ec9000;outline-offset:4px}
.actions a{padding:8px 15px;border-radius:9px;background:white;border:1px solid #d6dce6;font-weight:600}.actions a:first-child{background:#194fbc;border-color:#194fbc;color:#fff}
section{--accent:#08655a;margin:24px 0}.door{--accent:#3358ac}header{margin-bottom:12px}em,small{color:var(--accent);font-weight:700;font-size:13px;font-style:normal}em{margin-left:5px;vertical-align:middle;display:inline-block;background:color-mix(in srgb,var(--accent) 9%,white);padding:1px 9px;border-radius:6px}.whole{font-weight:600;color:var(--accent)}
.cards{display:grid;gap:14px;grid-template-columns:repeat(5,minmax(0,1fr))}.rv .cards{grid-template-columns:1fr 1fr}
.cards a{display:flex;flex-direction:column;position:relative;background:#fff;color:inherit;overflow:hidden;border-radius:15px;border:1px solid #dce2e8;box-shadow:0 2px 4px #172d4410}.rv .cards a{flex-direction:row}
.cards img{display:block;width:100%;height:226px;background:#182f39;object-fit:contain}.rv .cards img{width:126px;height:224px;align-self:center}
.cards div{padding:14px 16px;display:flex;flex-direction:column;align-items:flex-start;flex:1}.rv .cards div{padding:18px 22px}.rv .cards p{max-width:25em;text-wrap:pretty}.cards p{font-size:13px;padding:7px 0 16px}.cards b{color:var(--accent);margin-top:auto;font-size:13px}
.cards a:hover{border-color:var(--accent);box-shadow:0 4px 10px #172d4420}.actions a:hover,.whole:hover{text-decoration:underline}
.filename code{display:inline-block;color:#465e7c;margin-left:12px}.filename{font-size:12px;margin-top:8px;overflow-wrap:anywhere}footer{padding:16px 20px;background:#e9edf5;border-radius:12px;color:#41546c;line-height:1.85}
@media(min-width:1000px){.door .cards img{height:auto;aspect-ratio:9/16;object-fit:contain;object-position:center top}}
@media(max-width:960px){.door .cards{grid-template-columns:repeat(3,1fr)}.rv .cards div{padding:12px}.cards img{height:280px}.rv .cards img{width:110px;height:196px}}
@media(max-width:700px){main{padding-top:18px}h1{font-size:25px}.rv .cards,.door .cards{grid-template-columns:1fr}.door .cards a{flex-direction:row}.cards img,.rv .cards img{align-self:center;width:102px;height:182px}.cards div{padding:12px}.actions{gap:8px}h2{font-size:17px}.actions a{padding:7px 10px}header{gap:4px}}
</style></head><body><main><div class="top"><div><h1>游戏阶段验收</h1><p>点选画面直接试玩。检查前后衔接时，选择「完整作品」。</p></div>
<nav class="actions"><a target="_blank" rel="noopener" href="playable-workbench.html">打开工作台 ↗</a><a target="_blank" rel="noopener" href="playable-workbench-lite.html">精简版 ↗</a></nav></div>""" + ''.join(sections) + """<footer><strong>回看与批注</strong>　打开工作台，拖入对应游戏目录里的完整 HTML，在视口左上角选择阶段。「重玩」会回到这一段的开局。<br>
<strong>离线分享</strong>　保留整组文件及目录结构。单独发一段时，在工作台中选好阶段，打开同一菜单，点击「导出当前阶段」。</footer></main></body></html>"""


def build(kit):
    kit.mkdir(parents=True)
    for name in ['playable-workbench.html', 'playable-workbench-lite.html', 'release.json']:
        shutil.copyfile(RELEASE / name, kit / name)
    (kit / '画面').mkdir()
    sections = []
    for code, (name, revision, path, _, _) in GAMES.items():
        info, items, files = source(code)
        full = verified(code, 'full', info)
        verified(code, 'lite', info)
        dest = kit / name
        (dest / 'stage-previews').mkdir(parents=True)
        for relative, payload in files.items():
            (dest / relative).write_bytes(payload)
        cards = []
        for index, item in enumerate(items, 1):
            key = item['id']
            link = quote(f'{name}/stage-previews/{key}.stage.html')
            pic = f'{code}-full-{key}.png'
            data = (HERE / pic).read_bytes()
            if digest(data) != full['pictures'][pic]:
                raise RuntimeError(f'打包时图片已变更 · {pic}')
            (kit / '画面' / pic).write_bytes(data)
            title, desc = escape(item['name']), escape(item.get('description', ''))
            cards.append(f'<a target="_blank" rel="noopener" href="{link}">'
                         f'<img src="画面/{pic}?v={digest(data)[:12]}" alt="{title}开局画面">'
                         f'<div><small>{index:02d}</small><h3>{title}</h3><p>{desc}</p>'
                         f'<b>开始试玩　↗</b></div></a>')
        main = quote(name + '/' + path.name)
        sha = info['mainHash']
        sections.append(f'<section class="{code}" data-sha256="{sha}"><header><h2>{name} <em>{revision}</em></h2>'
                        f'<a class="whole" target="_blank" rel="noopener" href="{main}">完整作品 ↗</a></header>'
                        f'<div class="cards">{"".join(cards)}</div><p class="filename">'
                        f'工作台导入文件　<strong>{escape(path.name)}</strong>'
                        f'<code title="{sha}">SHA-256　{sha[:12]}</code></p></section>')
    (kit / '开始验收.html').write_text(gallery(sections), 'utf-8')
    target = kit.with_suffix('.zip')
    with ZipFile(target, 'w', compression=ZIP_DEFLATED, compresslevel=6) as out:
        for path in sorted(p for p in kit.rglob('*') if p.is_file()):
            out.writestr(path.relative_to(kit.parent).as_posix(), path.read_bytes())


if __name__ == '__main__':
    from refresh import main
    main()

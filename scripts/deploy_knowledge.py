"""Install the portable commands and workbench into a local pipeline without copying its private data."""

from __future__ import annotations
import argparse
from hashlib import sha256
from pathlib import Path
import json
import tempfile
from kbtools.pack import as_source, read_json, encode
from kbtools.operations import checksum

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CONFIG = "knowledge-center/center.json"
FORMAT = "playable-knowledge-installation"
SHELL = """<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<title>知识库与项目</title>
<meta http-equiv="refresh" content="0; url=knowledge-center/index.html">
<a href="knowledge-center/index.html">打开本地知识库与项目导航</a>
</html>
"""


def files():
    sources = {
        "tools/knowledge_hub.py": HERE / "knowledge_hub.py",
        "knowledge-center/README.md": ROOT / "docs/知识库与项目工作流.md",
        "知识库与建项.html": SHELL.encode("utf-8"),
    }
    for p in sorted((HERE / "kbtools").iterdir()):
        if p.is_file() and p.suffix in {".py", ".html", ".json"}:
            sources["tools/kbtools/" + p.name] = p
    for name in ("playable-workbench.html", "playable-workbench-lite.html", "release.json"):
        sources["knowledge-center/workbench/" + name] = ROOT / "distribution" / name
    return {k: (v if isinstance(v, bytes) else v.read_bytes()) for k, v in sources.items()}


def install(root, check=False):
    root = Path(root).resolve()
    if not root.is_dir() or root.parent == root:
        raise ValueError("请指定本地管线目录")
    marker = as_source(root, CONFIG)
    previous = read_json(marker) if marker.exists() else {"format": FORMAT, "files": {}}
    if previous.get("format") != FORMAT:
        raise ValueError("已存在其他版本的配置，请先核对")
    sources = files()
    version = read_json(ROOT / "distribution/release.json")
    hashes = {key: sha256(data).hexdigest() for key, data in sources.items()}
    for key, kind in [
        ("playable-workbench.html", "sha256"),
        ("playable-workbench-lite.html", "liteSha256"),
    ]:
        if hashes["knowledge-center/workbench/" + key] != version[kind]:
            raise ValueError("工作台发行物指纹不符，请先构建")
    if version["version"] != read_json(ROOT / "package.json")["version"]:
        raise ValueError("版本不匹配，请先构建")
    current = {
        "format": FORMAT,
        "version": version["version"],
        "files": hashes,
        "dashboard": "knowledge-center/index.html",
        "libraries": "knowledge-center/libraries",
        "cli": "tools/knowledge_hub.py",
    }
    sources[CONFIG] = encode(current, True) + b"\n"
    changed = {}
    for key, data in sources.items():
        dest = as_source(root, key)
        if dest.exists():
            if dest.is_symlink() or not dest.is_file():
                raise ValueError("目标不是普通文件 " + key)
            old = checksum(dest)
            if old == sha256(data).hexdigest():
                continue
            if key != CONFIG and old != previous["files"].get(key):
                raise ValueError("保留手工修改的文件 " + key)
        changed[key] = data
    if not check:
        with tempfile.TemporaryDirectory(dir=root) as temp:
            for key, data in changed.items():
                path = Path(temp) / key
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            for key in changed:
                dest = as_source(root, key)
                dest.parent.mkdir(parents=True, exist_ok=True)
                (Path(temp) / key).replace(dest)
                if checksum(dest) != sha256(changed[key]).hexdigest():
                    raise ValueError("安装校验失败 " + key)
        for name in ["libraries", "private", "reports", "examples", "workspaces"]:
            as_source(root, "knowledge-center/" + name).mkdir(exist_ok=True)
        ignore = as_source(root, "knowledge-center/.gitignore")
        if not ignore.exists():
            with ignore.open("x", encoding="utf8") as f:
                f.write("private/\nlibraries/\nworkbench/\nreports/\nworkspaces/\nexamples/\nindex.html\n")
    return {
        "root": str(root),
        "version": version["version"],
        "verified": len(sources) - len(changed) if check else len(sources),
        "pending" if check else "installed": list(changed),
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", required=True, type=Path)
    p.add_argument("--check", action="store_true", help="核对已安装内容，不写入")
    args = p.parse_args()
    try:
        result = install(args.root, args.check)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        if result.get("pending"):
            p.exit(1)
    except (ValueError, KeyError, TypeError, OSError) as err:
        p.exit(1, "安装未完成 · " + str(err) + "\n")

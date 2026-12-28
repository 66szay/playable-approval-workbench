"""Package a stock Creator 3.8.8 Web Mobile build into one offline preview.

The editor output stays read-only. Keep its loader, startup code and import map
semantics, including the origin of relative module specifiers.
"""
from __future__ import annotations

import base64
import gzip
import json
from pathlib import Path
import posixpath
import re

from . import build, workspace
from .audit_html import DEFAULT_MAX_HTML_BYTES, inspect_bytes
from .workspace import require

SHELL = Path(__file__).with_name("creator_shell") / "files.js"
MAP = "src/import-map.json"
INLINE = {"src/polyfills.bundle.js", "src/system.bundle.js", MAP}
REQUIRED = {"index.html", "index.js", "application.js", "style.css", "src/settings.json", *INLINE}
MIME = {
    ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm",
    ".txt": "text/plain", ".atlas": "text/plain", ".xml": "application/xml", ".plist": "application/xml",
    ".png": "image/png", ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".gif": "image/gif",
    ".webp": "image/webp", ".avif": "image/avif", ".svg": "image/svg+xml",
    ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".m4a": "audio/mp4",
    ".mp4": "video/mp4", ".webm": "video/webm", ".woff": "font/woff", ".woff2": "font/woff2",
    ".ttf": "font/ttf", ".otf": "font/otf",
}


def _read(root: Path) -> dict[str, bytes]:
    require(root.is_dir() and not workspace.linked(root), "需要原生 Creator web-mobile 构建目录")
    root = root.resolve(strict=True)
    files = {}
    for name in sorted(REQUIRED):
        file = build.local_path(root, name)
        require(file.is_file(), f"缺少标准 Creator 构建文件 · {name}，请关闭 MD5 Cache")
        files[name] = file.read_bytes()
    # Exclude sibling builds, transaction files, local logs and source maps.
    for directory in ("src", "cocos-js", "assets"):
        folder = build.local_path(root, directory)
        require(folder.is_dir(), f"缺少 Creator 构建目录 · {directory}")
        for item in sorted(folder.rglob("*")):
            require(not workspace.linked(item), f"预览不跟随链接 · {item}")
            key = item.relative_to(root).as_posix()
            if item.is_dir() or key in INLINE or item.suffix.lower() == ".map" or item.name.startswith("."):
                continue
            path = build.local_path(root, key)
            require(path.is_file() and path == item, f"构建文件路径无效 · {key}")
            if key in files:
                continue
            files[key] = path.read_bytes()
    return files


def _validate(files: dict[str, bytes]) -> dict:
    def read(name: str) -> dict:
        data = json.loads(files[name].decode("utf-8-sig"), object_pairs_hook=build.unique_fields)
        require(isinstance(data, dict), f"Creator 配置格式错误 · {name}")
        return data

    settings = read("src/settings.json")
    require(settings.get("CocosEngine") == "3.8.8", "需要 Creator 3.8.8 构建结果")
    assets = settings.get("assets", {})
    require(not assets.get("remoteBundles") and not assets.get("server"), "离线预览不支持远程资源包")
    effect = settings.get("rendering", {}).get("effectSettingsPath")
    if effect:
        require(posixpath.normpath(effect) in files, f"找不到渲染管线数据 · {effect}")
    module_map = read(MAP)
    imports = module_map.get("imports", {})
    require(isinstance(imports, dict) and "cc" in imports, "SystemJS 导入表缺少 cc")
    # The external map is relative to src/. Its inline equivalent lives at the build root.
    for key, spec in imports.items():
        require(isinstance(spec, str) and spec.startswith(("./", "../")), f"需要本地 SystemJS 模块 · {key}")
        name = posixpath.normpath(posixpath.join(posixpath.dirname(MAP), spec))
        require(name in files, f"缺少 SystemJS 模块 · {key} → {name}")
        imports[key] = "./" + name
    return module_map


def _archive(files: dict[str, bytes]) -> str:
    # Keep named images and sounds as whole data URIs for the asset inspector.
    # Compress scripts, settings, serialized scene graphs and binary files together.
    raw = bytearray()
    resources: dict[str, object] = {}
    aliases = {}
    seen: dict[tuple[str, str], str] = {}
    for name in sorted(files):
        if name in INLINE or name in {"index.html", "style.css"}:
            continue
        data = files[name]
        mime = MIME.get(Path(name).suffix.lower(), "application/octet-stream")
        identity = (mime, build.digest(data))
        if identity in seen:
            aliases[name] = seen[identity]
            continue
        seen[identity] = name
        if mime.startswith(("image/", "audio/", "video/", "font/")):
            resources[name] = "data:" + mime + ";base64," + base64.b64encode(data).decode("ascii")
        else:
            resources[name] = [len(raw), len(data), mime]
            raw.extend(data)
    packed = gzip.compress(bytes(raw), compresslevel=9, mtime=0)
    # Normalize gzip's host OS byte. RFC 1924 Base85 uses '<', which is unsafe
    # inside an HTML raw-text element, so use the unused '.' digit in its place.
    packed = packed[:9] + b"\xff" + packed[10:]
    text = base64.b85encode(packed, pad=True).replace(b"<", b".").decode("ascii")
    index = build.safe_json(dict(resources=resources, aliases=aliases, bytes=len(packed), expanded=len(raw)))
    return (f'<script id="creator-files" type="application/json">{index}</script>\n'
            f'<script id="creator-bytes" type="application/octet-stream">{text}</script>\n'
            f'<script>{SHELL.read_text("utf8")}</script>')


def pack(folder: Path) -> bytes:
    """Return the master HTML as UTF-8 bytes. Stage selection is added by the caller."""
    files = _read(folder)
    imports = _validate(files)
    html = files["index.html"].decode("utf-8-sig")
    css = files["style.css"].decode("utf-8-sig")
    require("Cocos3dGameContainer" in html and "GameCanvas" in html and not re.search(r"</style", css, re.I),
            "需要 Creator 原生 GameCanvas 和标准样式")
    html, count = re.subn(r"""<link\b[^>]*\bhref=["'](?:\./)?style\.css["'][^>]*>""",
                          lambda _: f"<style>{css}</style>", html, flags=re.I)
    require(count == 1, "Creator 样式引用缺失或重复")
    consumed: set[str] = set()

    def inline(match: re.Match[str]) -> str:
        key = match[1].removeprefix("./")
        require(key in INLINE and key not in consumed, f"不支持的额外启动脚本或重复引用 · {key}")
        consumed.add(key)
        if key == MAP:
            return '<script type="systemjs-importmap">' + build.safe_json(imports) + '</script>'
        code = files[key].decode("utf-8-sig")
        require(not re.search(r"</script", code, re.I), f"Creator 启动脚本含 HTML 结束标记 · {key}")
        prefix = _archive(files) if key == "src/system.bundle.js" else ""
        return prefix + "<script>\n" + code + "\n</script>"

    html = re.sub(r"""<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*</script\s*>""", inline, html, flags=re.I)
    require(consumed == INLINE, "需要 Creator 标准 SystemJS 启动脚本和导入表")
    # Let the supplied SystemJS implementation own linking and script execution.
    # Engine imports must start after gzip decoding has finished.
    html, count = re.subn(r"""<script>\s*System\.import\(\s*["']\./index\.js["']\s*\)""",
                          "<script>window.__creatorFilesReady.then(() => System.import('./index.js'))", html)
    require(count == 1, "需要 Creator 标准 System.import('./index.js') 启动入口")
    output = html.encode("utf8")
    audit = inspect_bytes(output, "index.html", DEFAULT_MAX_HTML_BYTES)
    require(not audit["codes"], f"Creator 单 HTML 审计失败 · {audit['codes']} · {len(output)} 字节")
    return output

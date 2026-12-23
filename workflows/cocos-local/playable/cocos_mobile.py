"""Build the delivery archive directly from validated Cocos project inputs and ccbuild chunks."""
from __future__ import annotations

import base64
import html
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from . import build, cocos_bundle, cocos_runtime, fingerprint, iteration, preview
from .workspace import require

PLATFORM = Path(__file__).with_name("cocos_mobile")
ORIGIN = "http://127.0.0.1:8503/"


def assemble(app: dict) -> tuple[dict[str, bytes], dict]:
    """Shared SystemJS platform. The project's compiler provides data and executable modules."""
    config = app["config"]
    engine = cocos_runtime.ensure(offline=True)
    files: dict[str, bytes] = {}
    for name, info in cocos_runtime.LOCK["engine"]["files"].items():
        raw = (engine / name).read_bytes()
        require(build.digest(raw) == info["sha256"], f"引擎文件在构建中发生变化 · {name}")
        files["cocos-js/" + name] = raw
    for name in ("index.js", "application.js"):
        files[name] = (PLATFORM / name).read_bytes()
    for name in ("system.bundle.js", "polyfills.bundle.js"):
        files["src/" + name] = (PLATFORM / name).read_bytes().split(b"//# sourceMappingURL=")[0]
    notices = (engine / "notices.txt").read_bytes()
    require(build.digest(notices) == cocos_runtime.LOCK["notices"]["sha256"], "引擎声明发生变化")
    notices += b"\nSystemJS 6.15.1\n" + (PLATFORM / "SYSTEMJS-LICENSE").read_bytes()
    name = html.escape(config["name"])
    files["index.html"] = f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<title>{name}</title><link id="cw-style" rel="stylesheet" href="style.css"></head><body>
<div id="GameDiv" cc_exact_fit_screen="true"><div id="Cocos3dGameContainer">
<canvas id="GameCanvas" tabindex="0"></canvas></div></div>
<script src="src/polyfills.bundle.js" charset="utf-8"></script>
<script src="src/system.bundle.js" charset="utf-8"></script>
<script src="src/import-map.json" type="systemjs-importmap" charset="utf-8"></script>
<script>System.import('./index.js').catch(console.error)</script></body></html>""".encode()
    files["style.css"] = app["css"].encode()
    files["src/import-map.json"] = b'{"imports":{"cc":"./../cocos-js/cc.js"}}'
    settings = dict(CocosEngine=cocos_runtime.LOCK["version"],
                    engine=dict(platform="web-mobile", debug=False, macros=dict(
                        CUSTOM_PIPELINE_NAME="CocosWeb", ENABLE_FLOAT_OUTPUT=True)),
                    screen=dict(frameRate=60, exactFitScreen=True), splashScreen=dict(totalTime=0),
                    rendering=dict(customPipeline=True, effectSettingsPath="src/effect.bin"),
                    assets=dict(preloadBundles=[], projectBundles=[], preloadAssets=[]))
    files["src/settings.json"] = build.safe_json(settings).encode()
    files["src/effect.bin"] = base64.b64decode(cocos_bundle.layout().split(",")[1])
    # Bundle assets as a SystemJS data module.
    data = dict(project=config, parameters=app["fields"], assets=app["images"], css=app["css"],
                notices=notices.decode("utf8"))
    # Use distinct filenames so imports never recurse into the bootstrap.
    files["assets/main/project.js"] = (
        "System.register([],function(publish){return {execute:function(){publish('data',JSON.parse(" +
        build.safe_json(build.safe_json(data)) + "));}};});\n").encode()
    # SystemJS loads cc.js and its actual dependencies. The gzip preview loader stays out.
    body = "\n;\n".join(app["scripts"][1:])
    files["src/chunks/bundle.js"] = (
        "System.register([],function(publish){return {execute:function(){publish('run',function(){\n" +
        body + "\n});}};});\n").encode()
    basenames = [Path(key).name.lower() for key in files if key.endswith(".js")]
    require(len(set(basenames)) == len(basenames), "JS 模块不能重名")
    return files, dict(inputFingerprint=fingerprint.input_fingerprint(app["hashes"]),
                       title=config["name"], levels=[level["id"] for level in config["levels"]])


def archive(files: dict[str, bytes]) -> bytes:
    data = BytesIO()
    with ZipFile(data, "w") as z:
        for name, raw in sorted(files.items()):
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            z.writestr(info, raw, compress_type=ZIP_DEFLATED, compresslevel=9)
    return data.getvalue()


def smoke(folder: Path, files: dict[str, bytes], metadata: dict) -> list[dict]:
    """Serve extracted files at an isolated origin. No development server or network access."""
    from playwright.sync_api import Error as BrowserError, sync_playwright
    results = []
    types = {".js": "text/javascript; charset=utf-8", ".json": "application/json",
             ".html": "text/html; charset=utf-8", ".css": "text/css", ".wasm": "application/wasm"}
    try:
        with sync_playwright() as api:
            browser = preview.launch(api, webgl=True)
            for width, height in preview.SIZES:
                ctx = browser.new_context(viewport=dict(width=width, height=height), service_workers="block",
                                          has_touch=True, offline=True)
                page = ctx.new_page()
                row: preview.Observation = dict(width=width, height=height, errors=[], blocked=[], ready=False)
                served: set[str] = set()

                def route(r, request, seen=served, obs=row):
                    url = request.url
                    key = urlsplit(url).path.lstrip("/")
                    if url.startswith(ORIGIN) and key in files:
                        seen.add(key)
                        path = folder / key
                        r.fulfill(path=path, content_type=types.get(path.suffix, "application/octet-stream"))
                    elif url.startswith(("data:", "blob:")):
                        r.continue_()
                    else:
                        obs["blocked"].append(url[:100])
                        r.abort()

                ctx.route("**/*", route)
                page.on("pageerror", lambda e, obs=row: obs["errors"].append(str(e)[:300]))
                page.on("console", lambda m, obs=row: obs["errors"].append(m.text[:300]) if m.type == "error" else None)
                page.on("websocket", lambda _, obs=row: obs["blocked"].append("websocket"))
                page.goto(ORIGIN + "index.html")
                page.wait_for_function("""() => !!document.body.dataset.failure ||
                    (window.localCocosStatus?.().frames >= 5 && window.cc?.director?.getScene())""", timeout=24000)
                boot = page.evaluate("() => window.localCocosStatus?.()")
                require(boot and boot["engine"] == "3.8.8" and boot["render"]["draws"] > 0,
                        f"本地 Cocos 工程未正常出帧 · {row['errors'][:2]}")
                row["scene"] = boot
                required = {"index.js", "application.js", "src/settings.json", "src/effect.bin", "cocos-js/cc.js",
                            "src/chunks/bundle.js", "assets/main/project.js"}
                require(required.issubset(served), f"未加载构建文件 · {required-served}")
                require(not row["errors"] and not row["blocked"],
                        f"移动端目录验证失败 · {row}")
                row["ready"] = True
                results.append(dict(**row, served=sorted(served)))
                ctx.close()
            browser.close()
    except BrowserError as exc:
        raise ValueError(f"Web Mobile 启动失败 · {row if 'row' in locals() else ''} · {exc}") from exc
    return results


def publish(project: Path) -> dict:
    root = project.resolve(strict=True)
    with iteration.iteration_lock(root):
        if build.local_path(root, "settings/v2/packages/v2-local.json").is_file():
            from . import creator_delivery
            verified = build.verify(root)
            require(verified.get("mobile"), "请先使用 build 生成完整本地构建")
            folder, archive_path, manifest = creator_delivery.destinations(root)
            return dict(status="verified", platform="web-mobile", directory=str(folder), archive=str(archive_path),
                        manifest=str(manifest), **verified["mobile"])
        raise ValueError("需要标准 TS 工程")

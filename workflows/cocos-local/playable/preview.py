"""Verify an offline preview against the actual file in two cold Chromium contexts."""
from __future__ import annotations

import os
import hashlib
from pathlib import Path
from typing import Any, Literal, NotRequired, TypedDict

from .audit_html import audit


class Observation(TypedDict):
    width: int
    height: int
    ready: bool
    blocked: list[str]
    errors: list[str]
    scene: NotRequired[dict]


class Receipt(TypedDict):
    sha256: str
    engine: str
    observations: list[Observation]
    workbench: NotRequired[dict]


SIZES = [(390, 844), (844, 390)]


def validate(path: Path, proof: Receipt | None = None, *,
             requested: Literal["html", "cursor-canvas"] = "html", max_bytes: int | None = None) -> str:
    if path.name.lower().endswith(".canvas.tsx"):
        if requested != "cursor-canvas":
            raise ValueError("CANVAS_EXPLICIT: Cursor Canvas requires an explicit request")
        if not path.is_file() or not path.stat().st_size:
            raise ValueError("CANVAS_EXPLICIT: missing source")
        return "cursor-source"
    if path.suffix.lower() not in {".htm", ".html"} or requested != "html":
        raise ValueError("PREVIEW_PROOF: provide an HTML file")
    if not proof or not isinstance(proof, dict) or not isinstance(proof.get("engine"), str) or not proof["engine"]:
        raise ValueError("PREVIEW_PROOF: missing browser evidence")
    result = audit(path, max_bytes)
    if result["static_status"] == "failed" or proof.get("sha256") != result["sha256"]:
        raise ValueError("PREVIEW_PROOF: static blocker or stale evidence")
    rows = proof.get("observations")
    if not isinstance(rows, list) or len(rows) != len(SIZES):
        raise ValueError("PREVIEW_PROOF: missing viewports")
    for row, size in zip(rows, SIZES, strict=True):
        if (not isinstance(row, dict) or (row.get("width"), row.get("height")) != size
                or row.get("ready") is not True or row.get("blocked") != [] or row.get("errors") != []):
            raise ValueError(f"PREVIEW_PROOF: cold load failed · {row}")
    return "offline-smoke"


def _events(page: Any, ctx: Any, row: Observation, url: str) -> None:
    def route(request_route: Any) -> None:
        req = request_route.request
        if (req.url == url and req.is_navigation_request()) or req.url.startswith(("data:", "blob:", "about:")):
            request_route.continue_()
        else:
            row["blocked"].append(req.resource_type)
            request_route.abort()

    ctx.route("**/*", route)
    page.on("pageerror", lambda error: row["errors"].append(str(error)[:256]))
    page.on("console", lambda msg: row["errors"].append(msg.text[:256]) if msg.type == "error" else None)
    page.on("websocket", lambda _: row["blocked"].append("websocket"))
    ctx.on("page", lambda _: row["blocked"].append("popup"))


def launch(api: Any, *, webgl: bool) -> Any:
    system = next((file for file in (Path("C:/Program Files/Google/Chrome/Application/chrome.exe"),
                                      Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"))
                   if file.is_file()), None)
    configured = os.environ.get("V2_CHROMIUM")
    if configured:
        system = Path(configured)
        if not system.is_absolute() or not system.is_file():
            raise ValueError("V2_CHROMIUM 需要有效的浏览器完整路径")
    return api.chromium.launch(headless=True, executable_path=system,
                               args=["--enable-unsafe-swiftshader"] if webgl else [])


def observe(path: Path, selector: str = "body", settle_ms: int = 1200, *,
            host: Path | None = None,
            creator: bool = False) -> Receipt:
    from playwright.sync_api import sync_playwright

    path = path.resolve(strict=True)
    url = path.as_uri()
    report: Receipt = {"sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "engine": "", "observations": []}
    # Each rotation starts with a fresh browser context, no page cache.
    with sync_playwright() as api:
        browser = launch(api, webgl=creator)
        report["engine"] = "Chromium " + browser.version
        for width, height in SIZES:
            ctx = browser.new_context(viewport={"width": width, "height": height},
                                      has_touch=True, service_workers="block", offline=True)
            page = ctx.new_page()
            row: Observation = {"width": width, "height": height, "ready": False, "blocked": [], "errors": []}
            report["observations"].append(row)

            _events(page, ctx, row, url)
            page.goto(url, wait_until="load", timeout=15000)
            if creator:
                page.wait_for_function("""() => {
                  const engine = window.cc, director = engine?.director;
                  const canvas = document.getElementById('GameCanvas');
                  return engine?.ENGINE_VERSION === '3.8.8' && director?.getScene() &&
                    director.getTotalFrames() > 3 && canvas?.width > 0 && canvas.height > 0;
                }""", timeout=25000)
                row["scene"] = page.evaluate("""() => ({
                    version:cc.ENGINE_VERSION, scene:cc.director.getScene().name,
                    frames:cc.director.getTotalFrames(), pipeline:cc.macro?.CUSTOM_PIPELINE_NAME,
                    models:cc.director.getScene().renderScene.models.length
                })""")
            page.wait_for_timeout(settle_ms)
            row["ready"] = (page.url == url and (selector == "body" or page.locator(selector).first.is_visible())
                            and page.evaluate("""() => !!document.body &&
                              [...document.body.querySelectorAll('*')].some(el => {
                                const b = el.getBoundingClientRect(), s = getComputedStyle(el);
                                return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' &&
                                  s.opacity !== '0' && b.right > 0 && b.bottom > 0 &&
                                  b.left < innerWidth && b.top < innerHeight
                              })"""))
            ctx.close()
        if host:
            report["workbench"] = host_audit(browser, path, host, report["sha256"], False)
        browser.close()
    return report


def host_audit(browser: Any, path: Path, host: Path, sha: str, scene: bool) -> dict:
    """Read actual workbench parameter bindings in a new offline context. Never click approval."""
    from .workbench import chinese
    page = browser.new_page(offline=True, service_workers="block", viewport={"width": 1440, "height": 960})
    page.goto(host.resolve(strict=True).as_uri())
    welcome = page.locator("[data-pj=empty]")
    if welcome.is_visible():
        welcome.click()
    page.locator("[data-work=params]").click()
    page.locator("#file-input").set_input_files(path)
    page.wait_for_function("() => !document.querySelector('#params-export').disabled", timeout=30000)
    info = page.evaluate("""async () => {
        let result;
        await window.exportPlayableSource(({params, originalHTML}) => {
            const profile = window.reviewParamProfiles.create(params, '本轮验收');
            const fields = params.descriptors.filter(f => !f.hidden && !f.readonly &&
                Object.hasOwn(profile.values, f.path) && Object.hasOwn(params.values, f.path))
                .map(f => ({...f, value:params.values[f.path]}));
            const manifest = originalHTML?.match(/<script id="playable-workbench" type="application\\/json">([^<]*)<\\/script>/);
            const spec = manifest && JSON.parse(manifest[1]);
            const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
            const descriptors = new Map(params.descriptors.map(f => [f.path, f]));
            const aligned = !!spec && equal(params.runtimeNodes, spec.nodes.map(n => n.id))
                && spec.parameters.length === descriptors.size && descriptors.size === params.descriptors.length
                && spec.parameters.every(f => {
                    const runtime = descriptors.get(f.path);
                    return runtime?.type === f.type && equal(runtime.default,f.default);
                });
            result = {fields, aligned};
        });
        return result;
    }""")
    if not info or not info["fields"] or (scene and not info["aligned"]):
        raise ValueError("WB_RUNTIME: 工作台没有可写参数或节点未完整绑定")
    fields = info["fields"]
    groups: dict[str, int] = {}
    for field in fields:
        group = field.get("group")
        if (not chinese(group) or not chinese(field.get("label")) or not field.get("path") or
                "default" not in field or "value" not in field or not field.get("type") or
                group in {"常规", "其他", "默认", "未分组", "未分类", "参数", "游戏参数"}):
            raise ValueError(f"WB_RUNTIME: 需要明确的中文分组、名称和真实上报值 · {field.get('path')}")
        groups[group] = groups.get(group, 0) + 1
    if len({f["path"] for f in fields}) != len(fields):
        raise ValueError("WB_RUNTIME: 参数路径重复")
    return dict(format="playable-parameter-audit", version=1, ok=True, sha256=sha, errors=[],
                fields=fields, writableCount=len(fields), groups=groups, hostSha256=hashlib.sha256(host.read_bytes()).hexdigest())

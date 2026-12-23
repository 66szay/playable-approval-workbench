"""Offline checks shared by the publish gate and per-stage QA."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from . import build, preview, workspace
from .workspace import require


def inspect_local(page: Any, stage: str) -> dict:
    page.wait_for_function("""() => window.localCocosStatus?.().frames >= 4 || document.body.dataset.failure""",
                           timeout=25000)
    info = page.evaluate("""() => ({...window.localCocosStatus?.(),
        stage:window.cocosStudy?.snapshot?.().level?.id || '', failure:document.body.dataset.failure})""")
    require(not info.get("failure") and info.get("engine") == "3.8.8" and info["scene"]
            and info["render"]["draws"] and info["stage"] == stage, f"本地 TS 引擎、关卡或首帧异常 · {info}")
    return info


def exercise(project: Path) -> dict:
    from playwright.sync_api import Error as BrowserError, sync_playwright

    root = project.resolve(strict=True)
    require(build.local_path(root, "settings/v2/packages/v2-local.json").is_file(), "需要标准 TS 工程")
    output = build.verify(root)["output"]
    target = workspace.entry(root, output["path"])
    entry = build.local_path(root, "settings/v2/packages/playable-stages.json")
    stages = workspace.read_json(entry)["stages"] if entry.exists() else [{"id": ""}]
    observations = []
    try:
        with sync_playwright() as api:
            browser = preview.launch(api, webgl=True)
            for width, height in preview.SIZES:
                for level in stages:
                    ctx = browser.new_context(viewport={"width": width, "height": height},
                                              has_touch=True, service_workers="block", offline=True)
                    page = ctx.new_page()
                    row: preview.Observation = {"width": width, "height": height, "ready": False, "blocked": [], "errors": []}
                    preview._events(page, ctx, row, target.as_uri())
                    suffix = "#playable-stage=" + level["id"] if len(stages) > 1 else ""
                    page.goto(target.as_uri() + suffix, wait_until="load", timeout=15000)
                    info = inspect_local(page, level["id"])
                    row["scene"] = info
                    row["ready"] = True
                    require(not row["errors"] and not row["blocked"], f"离线场景异常 · {row}")
                    observations.append(row)
                    ctx.close()
            engine = browser.version
            browser.close()
    except BrowserError as exc:
        raise ValueError(f"浏览器关卡验收失败 · {exc}") from exc
    require(build.verify(root)["output"] == output, "验收期间工程已变化")
    result = dict(status="passed", output=output, browser=engine, observations=observations)
    file = build.local_path(root, f"build/验收/{output['sha256'][:12]}/cocos-web.json")
    file.parent.mkdir(parents=True, exist_ok=True)
    workspace.atomic(file, json.dumps(result, ensure_ascii=False, indent=2).encode())
    return dict(status="passed", output=output, checks=len(observations), evidence=str(file))

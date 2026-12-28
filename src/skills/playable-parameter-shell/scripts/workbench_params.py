"""通过离线工作台读取或套用参数方案，按需审计完整试玩的可写分组。"""

import argparse
import hashlib
import json
import tempfile
from pathlib import Path

from playwright.sync_api import Error as BrowserError
from playwright.sync_api import TimeoutError as BrowserTimeout
from playwright.sync_api import sync_playwright

GENERIC_GROUPS = {
    "常规", "其他", "默认", "未分组", "未分类", "参数", "游戏参数",
    "default", "general", "other", "ungrouped", "parameters",
}


def read_report(page, game, prepare):
    welcome = page.locator("[data-pj=empty]")
    if welcome.is_visible():
        welcome.click()
    page.locator("[data-work=params]").click()
    page.locator("#file-input").set_input_files(game.resolve())
    if prepare:
        prepare(page)
        page.locator("#params-refresh").click()
    wait_for_fields(page)
    # Ask the host for its complete report. The DOM paginates long groups.
    return page.evaluate("""async () => {
        let result;
        await window.exportPlayableSource(({params, name}) => {
            const profile = window.reviewParamProfiles.create(params, name.replace(/\\.html?$/i, '') + '-参数');
            result = {profile, descriptors: params.descriptors, values: params.values};
        });
        if (!result) throw Error('当前试玩未返回参数报告');
        return result;
    }""")


def wait_for_fields(page):
    # A large scene may have blocked the first request while starting.
    for retry, timeout in enumerate((30000, 5000)):
        if retry:
            refresh = page.locator("#params-refresh")
            if not refresh.is_enabled():
                break
            refresh.click()
        try:
            page.wait_for_function(
                "() => !document.querySelector('#params-export').disabled", timeout=timeout
            )
            return
        except BrowserTimeout:
            pass
    status = page.locator("#params-status").inner_text()
    if "未报告可调参数" in status or "当前参数只读" in status:
        raise ValueError(f"当前画面可写参数为 0 项。工作台提示「{status}」")
    raise ValueError(f"未能读取可写参数。请检查场景是否已启动。工作台提示「{status}」")


def inspect_fields(report, audit):
    for field in report["descriptors"]:
        path = field["path"]
        if path not in report["profile"]["values"] or field.get("hidden") or field.get("readonly"):
            continue
        group = field["group"].strip() if isinstance(field.get("group"), str) else ""
        if not group or group.casefold() in GENERIC_GROUPS:
            audit["errors"].append(f"{path} 缺少明确的业务分组，请设置 group")
        labels = (field.get(k) for k in ("path", "label", "type"))
        if not all(isinstance(s, str) and s.strip() for s in labels) or "default" not in field:
            audit["errors"].append(f"{path} 缺少路径、名称、类型或默认值")
        if path not in report["values"]:
            audit["errors"].append(f"{path} 未报告实际值，不能用默认值代替")
        audit["fields"].append(
            {
                **field,
                "group": group,
                "value": report["values"].get(path),
                "options": field.get("options", {}),
            }
        )
        audit["groups"][group] = audit["groups"].get(group, 0) + 1
    audit["writableCount"] = len(audit["fields"])
    if not audit["fields"]:
        audit["errors"].append("没有可写的游戏参数，请检查目标场景及协议 2")
    if audit["errors"]:
        raise ValueError("参数审计未通过，" + "、".join(audit["errors"][:3]))


def apply_and_check(browser, page, profile, base, audit):
    result = page.evaluate("p => window.reviewParamProfiles.apply(p)", profile)
    print(f"已应用 {result['applied']} 项参数，跳过 {result['skipped']} 项。")
    if audit and result["skipped"]:
        raise ValueError("存在未应用的参数，请核对完整路径、类型和可写范围")
    binary = [p[0] if isinstance(p, list) else p for p in (profile.get("binaryPaths") or []) if p]
    types = profile.get("字段类型") or {}
    expected = {
        k: v
        for k, v in profile["values"].items()
        if k in base["values"] and k not in binary and (k not in types or types[k] == base["字段类型"].get(k))
    }
    if not expected or len(expected) != result["applied"]:
        raise ValueError("套用前后参数集合不一致，请等目标关卡初始化完成后重试")
    wait_for_fields(page)
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "playable.html"
        with page.expect_download() as download:
            page.locator("#export-game").click()
        download.value.save_as(target)
        # Cold start without the workbench's preview bridge, cache or local storage.
        standalone = browser.new_page(offline=True, viewport={"width": 1440, "height": 960})
        standalone.goto(target.as_uri())
        try:
            standalone.wait_for_function(
                """expected => {
                const values = window.__playableReviewParamsRuntime?.list()?.values;
                return values && Object.entries(expected).every(([path, value]) =>
                    Object.hasOwn(values, path) && JSON.stringify(values[path]) === JSON.stringify(value));
            }""",
                arg=expected,
            )
        except BrowserTimeout as error:
            raise ValueError(
                "独立重开导出的 HTML 后，上报值与方案不一致或未上报。请检查开局覆盖与实际消费点"
            ) from error
        finally:
            standalone.close()
        data = target.read_bytes()
    if audit:
        audit.update(exportSha256=hashlib.sha256(data).hexdigest(), verifiedPaths=list(expected))
    return data


def json_bytes(data):
    return (json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def run(workbench, game, output, profile=None, channel="chrome", audit_path=None, *, prepare=None):
    if not workbench.is_file() or not game.is_file() or (profile and not profile.is_file()):
        raise ValueError("请检查工作台、试玩和方案的输入路径")
    if game.suffix.lower() not in {".htm", ".html"}:
        raise ValueError("请选择自包含试玩 HTML。ZIP 可解压后选择其中的入口")
    if output.suffix.lower() != (".html" if profile else ".json"):
        raise ValueError("读取方案时输出 .json，套用方案时输出 .html")
    if audit_path and (audit_path.suffix.lower() != ".json" or audit_path.resolve() == output.resolve()):
        raise ValueError("--audit 需要单独的新 .json 文件")
    for path in (output, audit_path):
        if path and path.exists():
            raise ValueError(f"请选择新的输出路径，文件已存在 {path}")
        if path:
            path.parent.mkdir(parents=True, exist_ok=True)
    audit = {
        "format": "playable-parameter-audit",
        "version": 1,
        "ok": False,
        "sha256": hashlib.sha256(game.read_bytes()).hexdigest(),
        "writableCount": 0,
        "groups": {},
        "fields": [],
        "errors": [],
    }
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel=channel)
            page = browser.new_page(offline=True, viewport={"width": 1440, "height": 960})
            page.goto(workbench.resolve().as_uri())
            report = read_report(page, game, prepare)
            if audit_path:
                inspect_fields(report, audit)
            data = json_bytes(report["profile"])
            if profile:
                settings = json.loads(profile.read_text(encoding="utf-8-sig"))
                data = apply_and_check(
                    browser, page, settings, report["profile"], audit if audit_path else None
                )
            browser.close()
        if hashlib.sha256(game.read_bytes()).hexdigest() != audit["sha256"]:
            raise ValueError("检查期间输入 HTML 已变化，请确认版本后重新检查")
        with output.open("xb") as target:
            target.write(data)
        audit["ok"] = True
        print(f"已保存 {output.resolve()}")
    except (ValueError, OSError, BrowserError) as error:
        if not audit["errors"]:
            audit["errors"].append(str(error))
        raise
    finally:
        if audit_path:
            with audit_path.open("xb") as target:
                target.write(json_bytes(audit))
            print(f"参数审计 {audit_path.resolve()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbench", type=Path, help="离线试玩工作台 HTML")
    parser.add_argument("game", type=Path, help="自包含试玩 HTML")
    parser.add_argument("output", type=Path, help="新方案 .json，或已套用方案的试玩 .html")
    parser.add_argument("--apply", type=Path, metavar="PROFILE", help="要套用的参数方案 JSON")
    parser.add_argument("--audit", type=Path, metavar="AUDIT", help="审计可写字段与业务分组，另存新 JSON")
    parser.add_argument("--channel", default="chrome", help="Playwright 浏览器通道，默认 chrome")
    args = parser.parse_args()
    try:
        run(args.workbench, args.game, args.output, args.apply, args.channel, args.audit)
    except (ValueError, OSError, BrowserError) as error:
        parser.exit(1, f"{error}\n")

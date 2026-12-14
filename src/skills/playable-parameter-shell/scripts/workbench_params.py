"""Use the offline workbench to export a parameter profile or apply one to a playable."""

import argparse
import shutil
from pathlib import Path

from playwright.sync_api import TimeoutError as BrowserTimeout
from playwright.sync_api import sync_playwright


def run(workbench, game, output, profile, channel):
    if not workbench.is_file() or not game.is_file() or (profile and not profile.is_file()):
        raise ValueError("请检查工作台、试玩和方案的输入路径")
    if game.suffix.lower() not in {".htm", ".html"}:
        raise ValueError("请选择自包含试玩 HTML。ZIP 可解压后选择其中的入口")
    if output.suffix.lower() != (".html" if profile else ".json"):
        raise ValueError("读取方案时输出 .json，套用方案时输出 .html")
    if output.exists():
        raise ValueError(f"请选择新的输出路径，文件已存在 {output}")

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=channel)
        context = browser.new_context(offline=True, viewport={"width": 1440, "height": 960})
        page = context.new_page()
        page.set_default_timeout(30000)
        page.goto(workbench.resolve().as_uri())
        page.locator("[data-work=params]").click()
        page.locator("#file-input").set_input_files(game.resolve())
        try:
            page.wait_for_function("() => !document.querySelector('#params-export').disabled")
        except BrowserTimeout as error:
            status = page.locator("#params-status").inner_text()
            raise ValueError(f"当前画面没有可写参数。工作台提示「{status}」") from error

        if profile:
            # A startup-only parameter replaces the frame. Live changes leave a status message.
            frame = page.locator("#game-frame").element_handle()
            status = page.locator("#params-status")
            previous = status.inner_text()
            page.locator("#params-file").set_input_files(profile.resolve())
            page.wait_for_function(
                "([frame, old]) => !frame.isConnected || document.querySelector('#params-status').textContent !== old",
                arg=[frame, previous],
            )
            message = status.inner_text()
            if frame.evaluate("element => element.isConnected") and not message.startswith("已应用"):
                raise ValueError(f"工作台未能应用参数方案。{message}")
            if message.startswith("已应用"):
                print(message)

        with page.expect_download() as download:
            page.locator("#export-game" if profile else "#params-export").click()
        with download.value.path().open("rb") as source, output.open("xb") as target:
            shutil.copyfileobj(source, target)
        print(f"已保存 {output.resolve()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbench", type=Path, help="离线试玩工作台 HTML")
    parser.add_argument("game", type=Path, help="自包含试玩 HTML")
    parser.add_argument("output", type=Path, help="新方案 .json，或已套用方案的试玩 .html")
    parser.add_argument("--apply", type=Path, metavar="PROFILE", help="要套用的参数方案 JSON")
    parser.add_argument("--channel", default="chrome", help="Playwright 浏览器通道，默认 chrome")
    args = parser.parse_args()
    try:
        run(args.workbench, args.game, args.output, args.apply, args.channel)
    except (ValueError, OSError, BrowserTimeout) as error:
        parser.exit(1, f"{error}\n")

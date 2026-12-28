"""Create a standalone workbench preview. Never edit or execute any input."""

import argparse
import hashlib
import json
import math
import re
from pathlib import Path

LIMIT = 128 * 1024
START = "<!--wb-autoplay:start-->"
END = "<!--wb-autoplay:end-->"
# Match the workbench's document prologue, including an implicit HTML head.
PROLOGUE = re.compile(
    r"""\A\ufeff?(?:\s|<!--.*?-->|<!doctype\b[^>]*>)*"""
    r"""(?:<html(?:\s(?:[^"'>]|"[^"]*"|'[^']*')*)?>\s*)?(?:<!--.*?-->\s*)*"""
    r"""(?:<head(?:\s(?:[^"'>]|"[^"]*"|'[^']*')*)?>)?"""
    r"""(?:\s*<meta\b(?:[^"'>]|"[^"]*"|'[^']*')*>)*""",
    re.IGNORECASE | re.DOTALL,
)
ACTIONS = {
    "wait": {"ms"},
    "tap": {"target", "input", "duration", "timeout"},
    "drag": {"from", "to", "input", "duration", "timeout"},
    "key": {"code", "duration"},
    "waitFor": {"target", "text", "timeout"},
}
IDENT = r"(?:-?[^\W\d]|--)[\w-]*"
ATTR = r"""\[data-[a-zA-Z0-9_-]+(?:=(?:"[^"\\]*"|'[^'\\]*'|""" + IDENT + r"))?\]"
SELECTOR = re.compile(r"(?:canvas|button)?(?:[#.]" + IDENT + "|" + ATTR + r")*")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def fields(value, allowed):
    require(isinstance(value, dict) and value.keys() <= allowed, "清单对象或字段无效")


def text(value, maximum):
    require(
        isinstance(value, str) and value.strip() and len(value.encode("utf-16-le")) <= maximum * 2,
        f"文字须为 1–{maximum} 个字符",
    )


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def target(value):
    if isinstance(value, list):
        return len(value) == 2 and all(number(n) and 0 <= n <= 1 for n in value)
    if not isinstance(value, str) or not value:
        return False
    return re.fullmatch(r"@[\w.:-]{1,120}|\$[A-Za-z][a-zA-Z0-9_]{0,63}", value) or (
        len(value.encode("utf-16-le")) <= 320
        and not re.search(r"[\x00-\x1f]", value)
        and SELECTOR.fullmatch(value)
    )


def check_step(step, index, points):
    action = step.get("action") if isinstance(step, dict) else None
    require(isinstance(action, str) and action in ACTIONS, "动作无效")
    fields(step, {"action", "checkpoint", "label"} | ACTIONS[action])
    if "checkpoint" in step:
        mark = step["checkpoint"]
        fields(mark, {"stage", "point", "position"})
        pair = (mark.get("stage"), mark.get("point"))
        require(
            all(isinstance(v, str) and re.fullmatch(r"[\w.:-]{1,64}", v) for v in pair),
            "检查点阶段或点位名无效",
        )
        require(not index or points, "首步缺少检查点")
        require(pair not in points, "检查点重复")
        points.add(pair)
        if "position" in mark:
            pos = mark["position"]
            require(isinstance(pos, list) and len(pos) in (2, 3) and all(map(number, pos)), "检查点位置无效")
    if "label" in step:
        text(step["label"], 80)
    if action == "key":
        require(
            isinstance(step.get("code"), str)
            and re.fullmatch(r"Key[A-Z]|Digit[0-9]|Arrow(?:Up|Down|Left|Right)|Space|Enter", step["code"]),
            "按键无效",
        )
    if action in ("waitFor", "tap"):
        require(target(step.get("target")), "输入目标无效")
    if action == "drag":
        require(target(step.get("from")) and target(step.get("to")), "拖动目标无效")
    if not points:
        for key in ("from", "to", "target"):
            require(not (isinstance(step.get(key), str) and step[key].startswith("$")), "动态目标需要检查点")
    if "text" in step:
        text(step["text"], 120)
        require(step["target"][0] != "@", "场景节点不支持文本等待")
    require(step.get("input", "mouse") in ("mouse", "pointer", "touch"), "输入类型无效")
    for key, low, high in (
        ("timeout", 100, 60000),
        ("duration", int(action == "drag"), 30000),
        ("ms", 0, 60000),
    ):
        if key in step or (key == "duration" and action == "drag") or (key == "ms" and action == "wait"):
            n = step.get(key)
            require(number(n) and low <= n <= high and n == int(n), f"{key} 毫秒数无效")
    return step.get("ms", step.get("duration", 0))


def manifest_json(file):
    # The downloaded skill also runs offline with Python alone.
    data = json.loads(file.read_bytes().decode("utf-8-sig"))
    fields(data, {"version", "plans"})
    plans = data.get("plans")
    require(
        type(data.get("version")) is int
        and data["version"] == 1
        and isinstance(plans, list)
        and 1 <= len(plans) <= 33,
        "需要版本 1 的托管清单及 1–33 套脚本",
    )
    seen = set()
    for plan in plans:
        fields(plan, {"name", "goal", "stageId", "steps"})
        text(plan.get("name"), 48)
        text(plan.get("goal"), 240)
        stage = plan.get("stageId", "")
        require(
            isinstance(stage, str)
            and (not stage or re.fullmatch(r"[a-z][a-z0-9_-]{0,47}", stage))
            and stage not in seen,
            "起始阶段无效或重复",
        )
        seen.add(stage)
        steps = plan.get("steps")
        require(isinstance(steps, list) and 1 <= len(steps) <= 300, "每套托管脚本需有 1–300 个步骤")
        points = set()
        duration = 0
        for index, step in enumerate(steps):
            try:
                duration += check_step(step, index, points)
                require(duration <= 600000, "等待与操作累计超过 10 分钟")
            except ValueError as error:
                raise ValueError(f"第 {index + 1} 步 · {error}") from error
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).replace(
        "<", "\\u003c"
    )


def preview(source, manifest, probe, output):
    require(
        source.suffix.lower() in (".html", ".htm") and output.suffix.lower() in (".html", ".htm"),
        "原件与预览必须是 HTML 文件",
    )
    require(
        not output.is_symlink()
        and output.resolve() != source.resolve()
        and not (output.exists() and output.samefile(source)),
        "预览必须与原件分开保存",
    )
    original = source.read_bytes()
    html = original.decode("utf-8")
    require(
        not re.search(r"<!--wb-autoplay:|playable-autoplay|__WB_AUTOPLAY", html, re.IGNORECASE),
        "原件已有托管内容，请使用纯净构建",
    )
    require(re.search(r"<[a-zA-Z]", html[:LIMIT]), "未找到 HTML 标记")
    offset = PROLOGUE.match(html[:LIMIT]).end()
    block = (
        START
        + '<script id="playable-autoplay" type="application/json">'
        + manifest_json(manifest)
        + "</script>"
    )
    if probe:
        code = probe.read_bytes().decode("utf-8-sig")
        require(
            code.strip() and not re.search(r"</?script|<!--|-->|\x00", code, re.IGNORECASE),
            "预览探针必须是不含脚本标签和 HTML 注释的独立 JS 源码",
        )
        block += '<script id="playable-autoplay-probe">' + code + "</script>"
    block += END
    require(len((html[:offset] + block).encode("utf-8")) <= LIMIT, "托管预览块须完整位于前 128 KiB")
    result = (html[:offset] + block + html[offset:]).encode("utf-8")
    require(result.replace(block.encode("utf-8"), b"", 1) == original, "剥离预览块后与原件不符")

    output.parent.mkdir(parents=True, exist_ok=True)
    try:
        with output.open("xb") as handle:
            handle.write(result)
    except FileExistsError:
        require(output.is_file() and output.read_bytes() == result, "输出已有不同内容，请指定独立预览路径")
    return {
        "output": str(output),
        "sourceSha256": hashlib.sha256(original).hexdigest(),
        "previewSha256": hashlib.sha256(result).hexdigest(),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="保留纯净 HTML，仅向工作台独立预览副本注入托管数据")
    parser.add_argument("--source", type=Path, required=True, help="纯净完整 HTML")
    parser.add_argument("--manifest", type=Path, required=True, help="版本 1 的托管清单 JSON")
    parser.add_argument("--probe", type=Path, help="已核实可信的本地只读状态探针 JS")
    parser.add_argument("--output", type=Path, required=True, help="独立预览 HTML 文件")
    try:
        print(json.dumps(preview(**vars(parser.parse_args())), ensure_ascii=False))
    except (OSError, ValueError, OverflowError, RecursionError) as error:
        parser.error(str(error))

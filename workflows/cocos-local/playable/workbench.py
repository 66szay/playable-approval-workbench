"""Workbench package detection."""
import re


def require(condition, message):
    if not condition:
        raise ValueError('工作台 · ' + message)


def chinese(value):
    return isinstance(value, str) and re.search(r'[\u3400-\u9fff]', value)


def inspect_package(data: bytes) -> dict:
    """Static migration hints only. Never launch a supplied reference package."""
    text = data.decode("utf-8-sig")
    if re.search(r"""Cocos3dGameContainer|cocos[- ]?creator|cc\.director|cc\.game\.run|cocos-js/_virtual_cc|System\.register\(["']cc["']""",
                 text, re.I):
        return {"engine": "cocos", "runtime": "not-tested", "note": "回到 Creator 源工程核对场景与参数"}
    return {"engine":"unknown"}

"""Simplified playable pipeline v2. CLI stdout is one JSON value."""
import argparse
import json
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from . import __version__, build, cocos, fingerprint, iteration, workspace


def main() -> int:
    parser = argparse.ArgumentParser(prog="python -m playable", description=__doc__)
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command", required=True)
    runtime = sub.add_parser("cocos-runtime", help="按锁表获取并校验 16 项 Cocos Web 运行时")
    runtime.add_argument("--offline", action="store_true", help="只校验已有缓存，不联网")
    for name, help_text, arg in (
        ("init", "创建标准 Cocos TS 试玩工程", "PROJECT"),
        ("creator-import", "本地导入标准 Creator 资源，只补缺失的元数据", "PROJECT"),
        ("web-mobile", "校验已构建的 Web Mobile ZIP", "PROJECT"),
        ("cocos-qa", "离线逐关核验 Cocos Web 节点、渲染与阶段入口", "PROJECT"),
        ("bind", "显式接入已有工程并保护入口原件", "PROJECT"),
        ("status", "只读检查绑定、当前版本和全部历史原件", "PROJECT"),
        ("build", "验收并更新唯一工作台预览，按内容自动留版", "PROJECT"),
        ("verify", "只读核对输入、产物、清单及工作台当前版本", "PROJECT"),
        ("sync", "工作台恢复历史后，将当前原件同步回生成入口，保留源码", "PROJECT"),
        ("cocos", "检查 Cocos 序列化引用、脚本与工程记录", "PROJECT"),
        ("fingerprint", "计算 Cocos 构建输入指纹", "PROJECT"),
    ):
        cmd = sub.add_parser(name, help=help_text, description=help_text)
        cmd.add_argument("path", type=Path, metavar=arg)
        if name in {"build", "verify"}:
            cmd.add_argument("--max-bytes", type=int, help="原始字节上限，严格小于")
        if name == "init":
            cmd.add_argument("--template", choices=["creator"], default="creator")
            cmd.add_argument("--offline", action="store_true", help="只用已核验的本机引擎")
            cmd.add_argument("--name", help="Cocos 工程名")
        if name in {"bind", "status", "sync", "build", "verify"}:
            cmd.add_argument("--entry", help="核对会话实际入口，不能重定向构建")
        if name == "bind":
            cmd.add_argument("--engine", choices=["cocos"], required=True)
        if name == "status":
            cmd.add_argument("--history", action="store_true")
        if name == "build":
            cmd.add_argument("--parent", default="root", help="已有版本须填当前父版本 ID，仅空历史默认 root")
            cmd.add_argument("--offline", action="store_true", help="本地 TS 构建只使用已验证的引擎和类型缓存")
            cmd.add_argument("--title", required=True, help="本次调整说明")
            cmd.add_argument("--branch", help="从已有分支基线开发时指定新分支")
            cmd.add_argument("--workbench", type=Path, help="完整版工作台 HTML，默认查 V2_WORKBENCH 和相邻发行目录")
        if name == "verify":
            cmd.add_argument("--require-approval", action="store_true", help="同时核对工作台审批回执")
        if name == "cocos":
            cmd.add_argument("--builtin-meta-root", type=Path, help="Creator 内置 UUID 元数据目录")
        if name == "cocos":
            cmd.add_argument("--require-records", action="store_true", help="核对六阶段记录和最终 HTML")
    args = parser.parse_args()
    path: Path = getattr(args, "path", Path("."))
    result: Mapping[str, Any]
    try:
        match args.command:
            case "cocos-runtime":
                from . import cocos_runtime
                result = cocos_runtime.describe(offline=args.offline)
            case "creator-import":
                from . import local_import
                with iteration.iteration_lock(path.resolve(strict=True)):
                    result = local_import.import_assets(path)
            case "web-mobile":
                from . import cocos_mobile
                result = cocos_mobile.publish(path)
            case "cocos-qa":
                from . import cocos_qa
                result = cocos_qa.exercise(path)
            case "init":
                from . import creator_project
                result = creator_project.initialize(path, args.name, offline=args.offline)
            case "bind":
                result = workspace.bind(path, args.engine, args.entry)
            case "status":
                result = workspace.status(path, args.entry, args.history)
            case "sync":
                result = workspace.sync(path, args.entry)
            case "build":
                result = build.build(path, args.entry, args.max_bytes, title=args.title, parent=args.parent,
                                     branch=args.branch, host=args.workbench, offline=args.offline)
            case "verify":
                result = build.verify(path, args.entry, args.max_bytes, args.require_approval)
            case "cocos":
                result = cocos.audit_project(path, args.require_records, args.builtin_meta_root)
            case "fingerprint":
                result = fingerprint.fingerprint(path)
        failed = (result.get("status") in {"failed", "unverified", "mismatch"}
                  or result.get("static_status") == "failed")
    except (OSError, ValueError, KeyError, TypeError, RecursionError, OverflowError, ImportError) as exc:
        result = {"status": "invalid", "error": str(exc)}
        failed = True
    encoding = (sys.stdout.encoding or "").lower()
    print(json.dumps(result, ensure_ascii=encoding not in {"utf8", "utf-8"}, indent=2))
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())

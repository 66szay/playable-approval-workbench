"""Offline knowledge manager for a workbench or the production pipeline."""

from __future__ import annotations
import argparse
import json
from pathlib import Path
import sys
import zipfile

from kbtools.legacy import load_hope
from kbtools.pack import embed, save_json, verify
from kbtools.projects import ROUTES, analyze, create_project, load_manifest, match, split
from kbtools.operations import (
    archive_library,
    attach_posters,
    audit,
    catalog,
    change_report,
    create_game,
    install,
    lookup,
    project_index,
)
from kbtools.snapshot import snapshot, verify as verify_snapshot
from kbtools.portal import refresh


def cli():
    parser = argparse.ArgumentParser(description="离线知识库 · 维护、拆分、项目分析与建项")
    parser.add_argument(
        "--root", type=Path, default=Path(__file__).resolve().parents[1], help="开发管线根目录"
    )
    parser.add_argument("--report", type=Path, help="另存完整 JSON 报告")
    sub = parser.add_subparsers(dest="command", required=True)

    def cmd(name, help):
        return sub.add_parser(name, help=help, description=help)

    def source(p):
        p.add_argument("--source", required=True, type=Path)

    def out(p):
        p.add_argument("--out", type=Path, required=True)

    def library(p):
        p.add_argument("--library", required=True, help="知识库 ZIP、库 ID 或库名")

    def filters(p):
        p.add_argument("--kind")
        p.add_argument("--project")
        p.add_argument("--text")
        p.add_argument("--entry", action="append", default=[], help="可重复使用的条目标识")

    p = cmd("snapshot", "原库、模块、来源以及旧工具的 ZIP64 只读留档")
    out(p)
    p = cmd("snapshot-verify", "重新核对迁移留档")
    source(p)
    p.add_argument("--compare", action="store_true", help="也逐项核对当前原始目录")
    p = cmd("migrate", "从合成希望原始索引生成工作台可导入包")
    out(p)
    p.add_argument("--covers", type=Path, help="可选的本机渲染封面目录")
    p.add_argument("--replace", action="store_true", help="先留存旧包，成功后再替换")
    p = cmd("analyze", "从项目、资源目录或单 HTML 建立独立知识库")
    p.add_argument("--project", type=Path, required=True)
    p.add_argument("--name")
    p.add_argument("--id")
    p.add_argument("--engine", choices=["auto", *ROUTES], default="auto")
    p.add_argument(
        "--include-evidence",
        action="store_true",
        help="同时收录历史验收、测试和变体子目录，不用它们判断引擎",
    )
    p.add_argument("--brief", default="")
    p.add_argument("--replace", action="store_true")
    out(p)
    p = cmd("query", "分类、项目、中文关键词、文件指纹检索")
    library(p)
    filters(p)
    p.add_argument("--limit", type=int, default=20)
    p = cmd("split", "按选型条件拆库，自动带入静态依赖")
    library(p)
    filters(p)
    out(p)
    p.add_argument("--id", required=True)
    p.add_argument("--name", required=True)
    p.add_argument("--engine", choices=ROUTES)
    policy = p.add_mutually_exclusive_group()
    policy.add_argument("--archive-only", action="store_true", help="保留拒用、仅索引等记录，适用于归档")
    policy.add_argument(
        "--usable-only", action="store_true", help="过滤拒用、缺件及其上层引用，在本机报告中列出跳过项"
    )
    p = cmd("verify", "验证所有数据摘要、条目与引用")
    library(p)
    p = cmd("list", "列出当前管线已安装的本地库")
    p.add_argument("--deep", action="store_true")
    p = cmd("install", "核对导入包并登记为管线库。相同清单重复导入不会写入")
    source(p)
    p = cmd("archive", "移出已安装库，原件转存至 private/versions 可重新导入")
    p.add_argument("--id", required=True)
    p = cmd("compare", "比较两个知识库版本")
    library(p)
    p.add_argument("--other", required=True)
    p = cmd("embed", "生成已载入指定库的单文件工作台")
    library(p)
    out(p)
    p.add_argument("--workbench", type=Path)
    p.add_argument("--start-review", action="store_true")
    p = cmd("create", "生成独立知识库和开发工作流目录，不覆盖已有文件")
    library(p)
    out(p)
    p.add_argument("--engine", choices=ROUTES)
    p.add_argument("--brief", default="")
    p.add_argument("--name")
    p.add_argument("--compact", action="store_true", help="引用文件按需解包")
    p = cmd("scaffold", "将选型和执行阶段交给当前管线的建项工具。Cocos 创建前期规划目录")
    p.add_argument("--workspace", type=Path, required=True)
    p.add_argument("--slug", required=True)
    cmd("doctor", "核验库摘要及 HTML、团队 HTML 和 Cocos 工具")
    cmd("projects", "生成当前项目和开发入口的只读清单")
    cmd("refresh", "校验本地库并更新 knowledge-center/index.html 与项目目录")
    return parser


def execute(args):
    root = args.root.resolve()

    def file():
        return lookup(root, args.library)

    command = args.command
    if command == "snapshot":
        return snapshot(root, args.out)
    if command == "snapshot-verify":
        return verify_snapshot(args.source, root if args.compare else None)
    if command == "migrate":
        builder = load_hope(root)
        if args.covers:
            builder.doc["provenance"]["coverIssues"] = attach_posters(builder, args.covers)
        return builder.write(args.out, args.replace)
    if command == "analyze":
        b = analyze(args.project, args.name, args.id, args.engine, args.brief, args.include_evidence)
        return b.write(args.out, args.replace)
    if command in ("query", "split"):
        filters = dict(project=args.project, kind=args.kind, text=args.text, ids=args.entry)
        if command == "split":
            return split(
                file(),
                args.out,
                args.id,
                args.name,
                args.engine,
                not args.archive_only,
                args.usable_only,
                **filters,
            )
        doc = load_manifest(file())
        found = list(match(doc, **filters))
        found.sort(key=lambda e: -e.get("priority", 0))
        return {
            "matches": len(found),
            "entries": [
                {
                    k: v
                    for k, v in row.items()
                    if k in ("title", "id", "kind", "state", "summary", "project", "file", "userNote")
                }
                for row in found[: max(0, args.limit)]
            ],
        }
    if command == "embed":
        bench = args.workbench or root / "knowledge-center/workbench/playable-workbench.html"
        return embed(bench, file(), args.out, not args.start_review)
    if command == "list":
        return catalog(root, args.deep)
    if command == "verify":
        return verify(file())
    if command == "compare":
        return change_report(file(), lookup(root, args.other))
    if command == "install":
        return install(root, args.source)
    if command == "archive":
        return archive_library(root, args.id)
    if command == "doctor":
        return audit(root)
    if command == "projects":
        return project_index(root)
    if command == "refresh":
        return refresh(root)
    if command == "create":
        return create_project(
            file(), args.out.resolve(), args.engine, args.name, args.brief, not args.compact
        )
    if command == "scaffold":
        return create_game(root, args.workspace.resolve(), args.slug)
    raise ValueError("未知命令")


def main():
    parser = cli()
    args = parser.parse_args()
    try:
        if args.report and (
            args.report.exists()
            or (
                getattr(args, "out", None)
                and args.report.resolve()
                in (args.out.resolve(), args.out.resolve().with_suffix(".report.json"))
            )
        ):
            raise ValueError("报告已存在或与主输出冲突，请使用新文件名")
        result = execute(args)
        if args.report:
            save_json(args.report, result)
        if isinstance(result, dict) and result.get("warnings"):
            result = {**result, "warnings": len(result["warnings"])}
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 1 if args.command in ("doctor", "refresh") and result["issues"] else 0
    except (
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        RecursionError,
        OSError,
        zipfile.BadZipFile,
    ) as error:
        parser.exit(1, "操作未完成 · " + str(error) + "\n")


if __name__ == "__main__":
    sys.exit(main())

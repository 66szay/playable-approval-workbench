"""Inspect or finish a local workbench build. Never build, replace HTML, or approve."""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import unquote
from zipfile import ZIP_DEFLATED, BadZipFile, ZipFile, ZipInfo

# Standalone skill ZIPs carry a sibling copy of the workbench's version writer.
# In the repository and portable app use that same tool from the app root.
here = Path(__file__).resolve()
writer = here.with_name("project_versions.py")
if not writer.is_file():
    writer = here.parents[4] / "scripts/project_versions.py"
spec = importlib.util.spec_from_file_location("project_versions", writer)
versions = importlib.util.module_from_spec(spec)
spec.loader.exec_module(versions)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def local(root, name):
    path = root / name
    require(
        path.resolve() == path and path.is_relative_to(root) and path != root,
        f"请用工程内的真实路径，不能通过链接或上级目录跳转 · {name}",
    )
    return path


def file_info(root, path):
    require(path.is_file() and path.stat().st_size, f"缺少文件或为空 · {path.name}")
    return {"path": path.relative_to(root).as_posix(), "sha256": versions.sha(path.read_bytes())}


def source_snapshot(root, qa, files):
    """Keep only the explicitly named inputs, never an entire dirty checkout."""
    paths = [item["path"] for item in files]
    require(len(set(paths)) == len(paths), "源码清单重复")
    for name in paths:
        parts = Path(name).parts
        require(
            not any(p.lower() in (".git", ".workbench", "node_modules") for p in parts)
            and not parts[-1].lower().startswith(".env"),
            "不能归档版本库、依赖或环境配置",
        )
    archive = local(qa, "source-" + versions.sha(versions.text(files))[:12] + ".zip")
    if not archive.exists():
        with ZipFile(archive, "x") as out:
            for item in files:
                name = item["path"]
                data = local(root, name).read_bytes()
                require(versions.sha(data) == item["sha256"], "归档期间源码已变化 · " + name)
                out.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    with ZipFile(archive) as saved:
        require(
            paths == saved.namelist()
            and all(versions.sha(saved.read(item["path"])) == item["sha256"] for item in files),
            "源码快照不一致，请保留原件并核对",
        )
    return file_info(root, archive)


def read_entry(root, entry):
    profile = root / "build.json"
    if not entry and profile.exists():
        entry = json.loads(local(root, "build.json").read_text("utf-8-sig")).get("entry")
    if not entry:
        entry = "dist/index.html" if (root / "dist/index.html").is_file() else "index.html"
    path = local(root, entry)
    require(
        path.suffix.lower() in (".html", ".htm")
        and not re.search(r"\.(stage|standalone)\.html?$", path.name, re.IGNORECASE),
        "入口须为完整 HTML",
    )
    require(
        not {"验收", "qa", "evidence", "stage-previews", ".workbench", "reports", "temp"}.intersection(
            p.lower() for p in path.relative_to(root).parts[:-1]
        ),
        "不能将验收、缓存或阶段目录设为开发入口",
    )
    require(0 < path.stat().st_size <= versions.LIMIT, "入口为空或超出工作台版本限制")
    data = path.read_bytes()
    head = data.decode("utf-8-sig")[:131072]
    require(
        re.search(r"<[a-zA-Z]", head)
        and not re.search(
            r"""<meta\b[^>]*\bname\s*=\s*["'](?:playable-stage-link|playable-review-version)["']""",
            head[:8192],
            re.IGNORECASE,
        ),
        "入口无效、指向快捷页或工作台自身",
    )
    declarations = re.findall(
        r"""<script\b(?=[^>]*\bid\s*=\s*["']playable-stages["'])(?=[^>]*\btype\s*=\s*["']application/json["'])[^>]*>([^<]*)</script\s*>""",
        head,
        re.IGNORECASE,
    )
    stages = []
    if declarations:
        require(len(declarations) == 1, "阶段清单重复")
        config = json.loads(declarations[0])
        stages = [s["id"] for s in config["stages"]]
        require(
            config["version"] == 1
            and not config.get("defaultStage")
            and 2 <= len(stages) <= 32
            and len(set(stages)) == len(stages)
            and all(re.fullmatch("[a-z][a-z0-9_-]{0,47}", s) for s in stages),
            "阶段清单无效或入口默认跳到单独阶段",
        )
    return path, {
        "path": path.relative_to(root).as_posix(),
        "sha256": versions.sha(data),
        "bytes": len(data),
        "stages": stages,
    }


def current(doc):
    for v in doc["versions"]:
        for p in v["packages"]:
            if p["id"] == doc["current"]:
                return {
                    "versionId": v["id"],
                    "seq": v["seq"],
                    "packageId": p["id"],
                    "branch": v["branch"],
                    "parentId": v["parentId"],
                    "sha256": p["sha256"],
                    "source": v["source"],
                    **({"gitCommit": v["gitCommit"]} if v.get("gitCommit") else {}),
                }
    return None


def check_bundle(path, entry, info):
    with ZipFile(path) as archive:
        names = archive.namelist()
        require(
            len(names) == len(set(names)) and names.count(entry.name) == 1,
            "阶段 ZIP 中需有唯一的同名完整入口",
        )
        require(
            archive.getinfo(entry.name).file_size == info["bytes"]
            and versions.sha(archive.read(entry.name)) == info["sha256"],
            "阶段 ZIP 主文件与入口不一致",
        )
        expected = {f"stage-previews/{s}.stage.html" for s in info["stages"]}
        require(expected == {n for n in names if n.endswith(".stage.html")}, "快捷入口与阶段清单不一致")
        for stage in info["stages"]:
            name = f"stage-previews/{stage}.stage.html"
            require(archive.getinfo(name).file_size <= 65536, "阶段快捷页过大")
            link = archive.read(name)
            require(
                b"playable-stage-link" in link
                and f"../{entry.name}#playable-stage={stage}" in unquote(link.decode("utf-8"))
                and link == local(entry.parent, name).read_bytes(),
                f"阶段快捷入口不一致 · {stage}",
            )


def read_audit(path, digest, required):
    audit = json.loads(path.read_text("utf-8-sig"))
    require(
        audit["format"] == "playable-parameter-audit"
        and audit["version"] == 1
        and audit["ok"] is True
        and audit["sha256"] == digest
        and not audit["errors"],
        "参数审计未通过或来自不同 HTML",
    )
    fields = audit["fields"]
    paths = {f["path"] for f in fields}
    require(
        0 < len(paths) == len(fields) == audit["writableCount"]
        and all(
            f["path"].strip()
            and f["group"].strip()
            and f["label"].strip()
            and f["type"]
            and "default" in f
            and "value" in f
            for f in fields
        )
        and dict(Counter(f["group"] for f in fields)) == audit["groups"],
        "可写参数为空、重复或分组不一致",
    )
    missing = set(required) - paths
    require(not missing, "缺少预期参数 · " + ", ".join(sorted(missing)))
    return audit["groups"]


def finish(args, root, entry, info, doc, previous):
    require(not doc["archived"], "工程已归档")
    require(args.title.strip() and args.build.strip(), "请填写修改说明与实际构建方式")
    qa = local(root, args.qa or ("build/验收/" + info["sha256"][:12]))
    qa_parts = {p.lower() for p in qa.relative_to(root).parts}
    require(
        qa_parts.intersection(("验收", "qa", "evidence"))
        and not qa_parts.intersection((".git", ".workbench", "node_modules")),
        "验收目录须在验收、qa 或 evidence 下，以免重复扫包",
    )
    audit = local(root, args.audit)
    groups = read_audit(audit, info["sha256"], args.require_path)
    record = {
        "format": "playable-workbench-dev",
        "version": 1,
        "projectId": doc["id"],
        "title": args.title,
        "entry": info,
        "build": args.build,
        "source": [file_info(root, local(root, s)) for s in args.source],
        "audit": file_info(root, audit),
        "groups": groups,
        "evidence": [file_info(root, local(root, s)) for s in args.evidence],
    }
    if info["stages"] or args.stage_zip:
        require(info["stages"] and args.stage_zip, "多阶段作品须同时提供完整 HTML 清单和 --stage-zip")
        bundle = local(root, args.stage_zip)
        check_bundle(bundle, entry, info)
        record["stageZip"] = file_info(root, bundle)
    active = current(doc)
    if active and active["sha256"] == info["sha256"] and args.parent:
        parent = None if args.parent == "root" else args.parent
        require(active["parentId"] == parent, "已登记版本的父版不符，请核对来源，不要重复登记")
    versions.verify(root)
    pending = not active or active["sha256"] != info["sha256"]
    if pending:
        require(
            args.register and args.parent,
            "当前工作包和入口不同，请先同步，或显式指定 --register --parent 基线ID",
        )
        require(args.parent == (active["versionId"] if active else "root"), "父版已变化，请核对基线")
        require(
            not any(info["sha256"] == p["sha256"] for v in doc["versions"] for p in v["packages"]),
            "历史已有同摘要，请先核对并切回正确版本",
        )
    qa.mkdir(parents=True, exist_ok=True)
    record["sourceSnapshot"] = source_snapshot(root, qa, record["source"])
    if args.revision:
        record["revision"] = args.revision
    if pending:
        source = record["sourceSnapshot"]
        versions.register(
            root,
            [entry],
            args.title,
            args.parent,
            branch=args.branch,
            note=args.title,
            author="Agent",
            source=f"{source['path']} · {source['sha256']}",
            expected={"manifest": previous, "sha256": info["sha256"]},
        )
        doc, previous = versions.load(root)
        active = current(doc)
        versions.verify(root)
    require(
        active
        and active["sha256"] == info["sha256"]
        and versions.sha(entry.read_bytes()) == info["sha256"]
        and versions.load(root)[1] == previous,
        "核验期间入口或清单已变化，请复查",
    )
    record["current"] = active
    raw = versions.text(record)
    target = local(qa, "delivery.json")
    if target.exists() and target.read_bytes() != raw:
        target = local(qa, "delivery-" + versions.sha(raw)[:12] + ".json")
    if not target.exists():
        with target.open("xb") as stream:
            stream.write(raw)
    require(target.read_bytes() == raw, "回执校验失败")
    return dict(**record, receipt=target.relative_to(root).as_posix())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    check = sub.add_parser("check", help="只读核对入口、当前包及候选 SHA-256")
    done = sub.add_parser("finish", help="验证并记录交付，默认不登记、不改写入口")
    for action in (check, done):
        action.add_argument("--project", type=Path, default=Path.cwd())
        action.add_argument("--entry", help="实际协同入口，优先于工程 build.json")
    check.add_argument("--candidate", help="本轮实测完整 HTML，相对工程根")
    done.add_argument("--title", required=True)
    done.add_argument("--build", required=True, help="实际构建命令或过程，仅记录，不执行")
    done.add_argument("--source", action="append", required=True, help="同版源码输入清单或变更文件，可重复")
    done.add_argument("--revision", help="源码基线提交号或项目已有版本标识")
    done.add_argument("--evidence", action="append", required=True, help="验收记录或证据，可重复")
    done.add_argument("--audit", required=True, help="workbench_params.py --audit 产生的同版审计 JSON")
    done.add_argument("--require-path", action="append", default=[], help="要求在审计中存在的参数，可重复")
    done.add_argument("--stage-zip")
    done.add_argument("--qa", help="已有工程约定的本版证据目录")
    done.add_argument("--register", action="store_true", help="只为尚未留存的新内容追加一个版本")
    done.add_argument("--parent", help="登记时使用 check 返回的当前版本 ID，空工程用 root")
    done.add_argument("--branch")
    args = parser.parse_args()
    root = args.project.resolve(strict=True)
    doc, previous = versions.load(root)
    entry, info = read_entry(root, args.entry)
    if args.action == "finish":
        result = finish(args, root, entry, info, doc, previous)
    else:
        active = current(doc)
        candidate = file_info(root, local(root, args.candidate)) if args.candidate else None
        digest = (candidate or info)["sha256"]
        result = {
            "projectId": doc["id"],
            "archived": doc["archived"],
            "entry": info,
            "current": active,
            "candidate": candidate,
            "qa": "build/验收/" + digest[:12],
            "matchingVersions": [
                v["seq"] for v in doc["versions"] if any(p["sha256"] == digest for p in v["packages"])
            ],
            "aligned": bool(active and active["sha256"] == info["sha256"] == digest),
        }
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, KeyError, OSError, BadZipFile, AttributeError) as exc:
        sys.exit("工作台交付检查失败 · " + str(exc))

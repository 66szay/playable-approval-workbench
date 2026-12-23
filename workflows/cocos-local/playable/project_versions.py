"""Local bridge for versioned playable outputs. Python 3.10+, no dependencies.

Use 'protect' on existing outputs before a build, then 'register' on the new
HTML files. A project folder can be initialized here or in the offline editor.
No command runs a build, rewrites a playable or copies the source project.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

FORMAT = "playable-workbench-project"
LIMIT = 128 * 1024 * 1024


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def uid():
    return str(uuid.uuid4())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def text(obj):
    return (json.dumps(obj, ensure_ascii=False, indent=2) + "\n").encode()


def internal(root, name):
    item = root / ".workbench" / name
    if not item.resolve().is_relative_to(root) or item.resolve() != item:
        raise ValueError("工程管理路径不能通过链接指向其他位置")
    return item


def keypath(root, digest):
    if not isinstance(digest, str) or not re.fullmatch("[a-f0-9]{64}", digest):
        raise ValueError("文件指纹无效")
    return internal(root, "objects/" + digest)


def contents(doc):
    for version in doc["versions"]:
        yield from version["packages"]
    yield from doc["records"]
    yield from doc["drafts"]
    yield from (r["preview"] for r in doc["records"] if r.get("preview"))
    yield from (e["file"] for e in doc["log"] if e.get("file"))


def load(root):
    source = internal(root, "project.json")
    if source.stat().st_size > 48 * 1024**2:
        raise ValueError("工程清单过大")
    data = source.read_bytes()
    doc = json.loads(data)
    if doc.get("format") != FORMAT or doc.get("schemaVersion") != 1:
        raise ValueError("请使用可识别的工作台工程目录")
    parents = {v["id"]: v["parentId"] for v in doc["versions"]}
    packages = {}
    for n, v in enumerate(doc["versions"], 1):
        if v["seq"] != n or len(parents) != len(doc["versions"]) or not v["packages"]:
            raise ValueError("版本序号、标识或包体无效")
        seen = set()
        node = v["id"]
        while node is not None:
            if node in seen or node not in parents:
                raise ValueError("父版本关系无效")
            seen.add(node)
            node = parents[node]
        for file in v["packages"]:
            if file["id"] in packages:
                raise ValueError("包体标识重复")
            packages[file["id"]] = (v["id"], file["sha256"], file["size"])
    if (packages and doc["current"] not in packages) or (not packages and doc["current"] is not None):
        raise ValueError("工程基线损坏")
    for delivery in doc["deliveries"]:
        for item in delivery["items"]:
            if packages.get(item["packageId"]) != (item["versionId"], item["sha256"], item["size"]):
                raise ValueError("交付单引用不一致")
    return doc, data


@contextmanager
def writer(root):
    path = internal(root, ".registering")
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        handle = path.open("x", encoding="utf-8")
    except FileExistsError:
        raise ValueError("已有登记任务，请等待完成，或核对 .registering 是否为中断残留") from None
    try:
        with handle:
            handle.write(str(os.getpid()))
        yield
    finally:
        path.unlink(missing_ok=True)


def save(root, doc, previous):
    doc["generation"] += 1
    doc["updatedAt"] = now()
    path = internal(root, "project.json")
    raw = text(doc)
    if len(raw) > 48 * 1024**2:
        raise ValueError("工程清单过大")
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        stage = Path(tmp) / "manifest.tmp"
        stage.write_bytes(raw)
        if (path.read_bytes() if path.exists() else None) != previous:
            raise ValueError("清单被另一窗口改动，请重新读取后再登记")
        os.replace(stage, path)
    if path.read_bytes() != raw:
        raise ValueError("工程清单被外部改动，请停止写入并核对")


def event(doc, message, version=None):
    doc["log"].append(dict(at=now(), text=message, versionId=version))


def create(root, name, engine, source="", brief=""):
    if not name.strip() or len(name) > 120:
        raise ValueError("请提供有效的工程名称")
    with writer(root):
        if internal(root, "project.json").exists():
            raise ValueError("目录已有工程，未覆盖")
        doc = dict(
            format=FORMAT,
            schemaVersion=1,
            id=uid(),
            name=name,
            engine=engine,
            source=source,
            brief=brief,
            generation=0,
            createdAt=now(),
            updatedAt=now(),
            archived=False,
            current=None,
            versions=[],
            records=[],
            drafts=[],
            deliveries=[],
            log=[],
        )
        event(doc, "建立工作台工程")
        save(root, doc, None)
        return doc


def find_base(doc, selector):
    if selector in ("root", "unknown"):
        return None
    for v in doc["versions"]:
        if selector == "current" and any(f["id"] == doc["current"] for f in v["packages"]):
            return v
        if selector == v["id"] or (selector.lstrip("#").isdigit() and int(selector.lstrip("#")) == v["seq"]):
            return v
    raise ValueError("找不到指定基线。首版请明确使用 --parent root 或 --parent unknown")


def archive_bytes(root, file, data):
    digest = sha(data)
    target = keypath(root, digest)
    target.parent.mkdir(exist_ok=True)
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            stage = Path(tmp) / "object"
            stage.write_bytes(data)
            try:
                os.link(stage, target)
            except FileExistsError:
                pass
            except OSError:
                with target.open("xb") as out:
                    out.write(data)
    if target.stat().st_size != len(data) or sha(target.read_bytes()) != digest:
        raise ValueError("归档内容不匹配，请检查 " + file.name)
    return digest


def register(root, files, title, parent, branch=None, note="", source="", author="", protect=False, spec="",
             *, expected=None):
    if not files:
        raise ValueError("至少指定一份自包含 HTML")
    if not title.strip() or len(title) > 120:
        raise ValueError("标题须为 1 至 120 个字符")
    with writer(root):
        doc, previous = load(root)
        base = find_base(doc, parent)
        original = {f["sha256"] for v in doc["versions"] for f in v["packages"]}
        # Optional compare-and-swap for a single audited development build.
        # Keep manual registration (including intentional duplicates) unchanged.
        if expected is not None:
            if len(files) != 1 or protect or doc["archived"] or previous != expected["manifest"]:
                raise ValueError("登记前工程已变化或无法写入，请重新核对工作包")
            if expected["sha256"] in original:
                raise ValueError("此包已留版，请核对当前版本后复用")
        packages = []
        for raw in files:
            path = Path(raw).resolve(strict=True)
            if path.suffix.lower() not in (".html", ".htm") or not 0 < path.stat().st_size <= LIMIT:
                raise ValueError("只接受不超过 128 MiB 的自包含 HTML")
            data = path.read_bytes()
            if expected is not None and sha(data) != expected["sha256"]:
                raise ValueError("登记前入口内容已变化，请重新验收")
            if not re.search(r"<[a-zA-Z][\s\S]*>", data.decode("utf-8")):
                raise ValueError("缺少 HTML 标记 · " + path.name)
            digest = archive_bytes(root, path, data)
            if protect and digest in original:
                continue
            rel = path.relative_to(root).as_posix() if path.is_relative_to(root) else path.name
            inputs = []
            if base:
                matched = [f for f in base["packages"] if f["name"] == path.name]
                if len(matched) == 1:
                    inputs.append(matched[0]["id"])
                elif len(base["packages"]) == len(files) == 1:
                    inputs.append(base["packages"][0]["id"])
            packages.append(
                dict(
                    id=uid(),
                    name=path.name,
                    paths=[rel],
                    sha256=digest,
                    size=len(data),
                    spec=spec,
                    inputs=inputs,
                )
            )
        if not packages:
            return dict(protected=True, added=0, message="原件均已归档")
        branch = (branch or (base["branch"] if base else "主线")).strip()
        if not branch or len(branch) > 64:
            raise ValueError("分支名称须为 1 至 64 个字符")
        if base and any(v["parentId"] == base["id"] and v["branch"] == branch for v in doc["versions"]):
            raise ValueError("基线已有此分支的后续版本，请用 --branch 指定新的分支名称")
        v = dict(
            id=uid(),
            seq=len(doc["versions"]) + 1,
            at=now(),
            title=title,
            note=note,
            branch=branch,
            parentId=base["id"] if base else None,
            origin="confirmed" if base else parent,
            kind="script",
            source=source,
            author=author,
            packages=packages,
        )
        doc["versions"].append(v)
        if not protect or doc["current"] is None:
            doc["current"] = packages[0]["id"]
        event(doc, ("构建前保护" if protect else "登记构建") + " · " + title, v["id"])
        save(root, doc, previous)
        return v


def verify(root, export=None):
    doc, data = load(root)
    objects = {f["sha256"]: f["size"] for f in contents(doc)}
    if export and (sum(objects.values()) > 1024**3 or len(objects) > 50000):
        raise ValueError("超出便携工程容量，请保留目录")
    for digest, size in objects.items():
        item = keypath(root, digest)
        if not 0 < size <= LIMIT or item.stat().st_size != size or sha(item.read_bytes()) != digest:
            raise ValueError("历史原件指纹或长度不匹配 · " + digest)
    if export:
        export = Path(export)
        if not export.name.endswith(".playproj.zip"):
            raise ValueError("备份文件使用 .playproj.zip 后缀")
        with tempfile.TemporaryDirectory(dir=export.parent) as tmp:
            target = Path(tmp) / "archive.zip"
            with zipfile.ZipFile(target, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=4) as z:
                z.writestr("project.json", data)
                z.writestr("project.sha256", sha(data))
                for digest in objects:
                    block = keypath(root, digest).read_bytes()
                    if sha(block) != digest:
                        raise ValueError("导出时原件已变化")
                    z.writestr("objects/" + digest, block)
            if internal(root, "project.json").read_bytes() != data:
                raise ValueError("导出时工程已变化")
            with export.open("xb") as out, target.open("rb") as stream:
                while chunk := stream.read(1024**2):
                    out.write(chunk)
    return dict(
        name=doc["name"],
        generation=doc["generation"],
        versions=len(doc["versions"]),
        current=doc["current"],
        files=len(objects),
        bytes=sum(objects.values()),
        verified=True,
    )


def main():
    parser = argparse.ArgumentParser(description="保留构建前原件，登记新的工作台版本。文件路径相对调用目录。")
    parser.add_argument("--project", required=True, type=Path, help="工作台工程根目录")
    actions = parser.add_subparsers(dest="action", required=True)
    init = actions.add_parser("init", help="建立空白工程")
    init.add_argument("--name", required=True)
    init.add_argument("--engine", choices=["auto", "html", "team-html", "cocos"], default="auto")
    init.add_argument("--source", default="")
    for name in ("protect", "register"):
        sub = actions.add_parser(name, help="保护待覆盖原件" if name == "protect" else "登记新构建")
        sub.add_argument("files", type=Path, nargs="+")
        sub.add_argument(
            "--title", default="构建前存档" if name == "protect" else None, required=name == "register"
        )
        sub.add_argument("--note", default="")
        sub.add_argument("--author", default="")
        sub.add_argument("--source", default="", help="可核对的源码提交或构建依据")
        sub.add_argument("--spec", default="")
        if name == "register":
            sub.add_argument("--parent", required=True, help="基线编号、版本 ID、current、root 或 unknown")
            sub.add_argument("--branch")
    actions.add_parser("verify", help="逐项核验已保存的文件")
    actions.add_parser("status", help="显示版本与基线")
    exp = actions.add_parser("backup", help="导出工程备份，不覆盖同名文件")
    exp.add_argument("output", type=Path)
    args = parser.parse_args()
    root = args.project.resolve()
    if args.action == "init":
        result = create(root, args.name, args.engine, args.source)
    elif args.action in ("protect", "register"):
        result = register(
            root,
            args.files,
            args.title,
            getattr(args, "parent", "unknown"),
            getattr(args, "branch", None),
            args.note,
            args.source,
            args.author,
            args.action == "protect",
            args.spec,
        )
    elif args.action == "status":
        doc, _ = load(root)
        result = {k: doc[k] for k in ("id", "name", "engine", "generation", "current", "versions")}
    else:
        result = verify(root, getattr(args, "output", None))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as exc:
        sys.exit("登记失败 · " + str(exc))

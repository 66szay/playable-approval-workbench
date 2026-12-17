"""Portable, non-executing project workflow. Python 3.10+, no installed packages required."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import tempfile
import time
import zipfile

ROOT = Path(__file__).resolve().parent


def read(path):
    return json.loads(path.read_bytes())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def safe(name):
    if (
        not isinstance(name, str)
        or not name
        or re.search(r"[:\\\x00-\x1f]", name)
        or any(not s or s in {".", ".."} for s in name.split("/"))
    ):
        raise ValueError("不安全的文件路径")

    def component(s):
        s = re.sub('[<>"|?*]', "_", s).strip(" .")
        return "_" + s if not s or re.match(r"^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)", s, re.I) else s

    return "/".join(component(s) for s in name.split("/"))


def package(root):
    info = read(root / "workflow.json")
    p = root / "knowledge.playkb.zip"
    if info.get("format") != "playable-workflow" or info.get("version") != 1:
        raise ValueError("工作流清单格式不符")
    actual = hashlib.sha256()
    with p.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            actual.update(chunk)
    if actual.hexdigest() != info["librarySha256"]:
        raise ValueError("知识包指纹已变化，请重新生成项目包")
    return info, p


def inspect(root, target=None, query=None):
    info, path = package(root)
    result = {}
    with zipfile.ZipFile(path) as z:
        if z.getinfo("knowledge.json").file_size > 48 * 1024**2:
            raise ValueError("清单过大")
        doc = json.loads(z.read("knowledge.json"))
        if doc.get("format") != "playable-knowledge" or doc["version"] != 1 or doc["id"] != info["library"]:
            raise ValueError("项目与知识库不匹配")
        if query is not None:
            terms = query.casefold().split()
            files = {f["id"]: f for f in doc["files"]}

            def matches(e):
                searchable = [
                    e.get(k)
                    for k in [
                        "id",
                        "title",
                        "kind",
                        "project",
                        "summary",
                        "tags",
                        "search",
                        "userNote",
                        "members",
                        "state",
                    ]
                ]
                searchable.append(files.get(e.get("file"), {}))
                text = json.dumps(searchable, ensure_ascii=False).casefold()
                return all(t in text for t in terms)

            return [
                {"id": e["id"], "title": e["title"], "kind": e["kind"], "project": e["project"]}
                for e in doc["entries"]
                if matches(e)
            ]
        verified = set()
        names = set()
        result["indexedOnly"] = []
        result["blocked"] = []
        result["written"] = []
        total = 0
        for row in doc["files"]:
            if row.get("missing"):
                result["indexedOnly"].append(row["id"])
                continue
            digest = row["sha256"]
            if not re.fullmatch("[a-f0-9]{64}", digest):
                raise ValueError("指纹无效")
            entry = z.getinfo("blobs/" + digest)
            total += entry.file_size
            if not 0 <= entry.file_size == row["size"] <= 128 * 1024**2 or total > 4 * 1024**3:
                raise ValueError("包内未压缩体积超出限制")
            if target or digest not in verified:
                data = z.read(entry)
                if sha(data) != digest:
                    raise ValueError("原件不完整 " + row["path"])
                verified.add(digest)
            if row.get("state") in ("blocked", "missing"):
                result["blocked"].append(row["id"])
                continue
            if target:
                rel = safe(row["project"].replace(":", "_") + "/" + row["path"])
                if rel.casefold() in names:
                    raise ValueError("重名文件 " + rel)
                names.add(rel.casefold())
                p = target / rel
                if not p.resolve().is_relative_to(target.resolve()):
                    raise ValueError("无效路径")
                p.parent.mkdir(parents=True, exist_ok=True)
                with p.open("xb") as f:
                    f.write(data)
                result["written"].append(dict(id=row["id"], path=rel, sha256=digest))
        result.update(verifiedBlobs=len(verified), project=info["name"], entries=len(doc["entries"]))
        return result


def publish_directory(stage, target):
    # Windows can briefly lock a new directory after ZIP extraction. Retry
    # only the same-directory handoff and never replace a pre-existing path.
    for delay in (0.05, 0.1, 0.2, 0.4, 0.8, 1.6, None):
        if target.exists() or target.is_symlink():
            raise ValueError("目录已存在，保留已有文件 " + str(target))
        try:
            stage.rename(target)
            return
        except PermissionError as exc:
            if delay is None or getattr(exc, "winerror", None) not in (5, 32, 33):
                raise
            time.sleep(delay)


def unpack(root):
    target = root / "references"
    if target.exists():
        raise ValueError("references 已存在，保留已有工作文件")
    with tempfile.TemporaryDirectory(dir=root) as temp:
        stage = Path(temp) / "references"
        stage.mkdir()
        result = inspect(root, stage)
        (stage / "_inventory.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2), encoding="utf8"
        )
        publish_directory(stage, target)
    return {
        "folder": str(target),
        "files": len(result["written"]),
        "excluded": len(result["blocked"]) + len(result["indexedOnly"]),
    }


def status(root):
    info, _ = package(root)
    steps = []
    for step in info["steps"]:
        sid, title, _ = step
        if not re.fullmatch("[a-z0-9-]+", sid):
            raise ValueError("无效阶段")
        record = root / "records" / (sid + ".json")
        state = "待记录"
        if record.is_file():
            saved = read(record)
            file = (root / saved["file"]).resolve()
            state = "证据已变动"
            if (
                file.is_relative_to(root.resolve())
                and file.is_file()
                and saved.get("librarySha256") == info["librarySha256"]
                and sha(file.read_bytes()) == saved["sha256"]
            ):
                state = "已记录"
        steps.append(dict(id=sid, name=title, status=state))
    return {
        "name": info["name"],
        "provider": info["provider"],
        "steps": steps,
        "next": next((s["id"] for s in steps if s["status"] != "已记录"), None),
        "note": "记录是证据指纹，不代表用户批准或渠道验收。",
    }


def record(root, step, file, note):
    # Normalize both the project directory and the evidence path. Windows
    # temp paths may use the short username while resolve() returns its alias.
    root = Path(root).resolve()
    info, _ = package(root)
    if not re.fullmatch("[a-z0-9-]+", step) or step not in {x[0] for x in info["steps"]}:
        raise ValueError("无效阶段")
    file = (root / file).resolve()
    if not file.is_relative_to(root.resolve()) or not file.is_file():
        raise ValueError("请选择项目内的真实证据文件")
    if not file.stat().st_size:
        raise ValueError("证据为空")
    dest = root / "records"
    dest.mkdir(exist_ok=True)
    if not dest.resolve().is_relative_to(root.resolve()):
        raise ValueError("记录目录无效")
    target = dest / (step + ".json")
    data = dict(
        step=step,
        file=file.relative_to(root).as_posix(),
        sha256=sha(file.read_bytes()),
        librarySha256=info["librarySha256"],
        note=note,
    )
    if target.exists():
        old = target.read_bytes()
        backup = dest / (step + "-" + sha(old)[:16] + ".json")
        if not backup.exists():
            with backup.open("xb") as f:
                f.write(old)
    with tempfile.TemporaryDirectory(dir=dest) as stage:
        tmp = Path(stage) / "record.json"
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf8")
        tmp.replace(target)
    return status(root)


def main():
    parser = argparse.ArgumentParser(description="项目知识库与流程记录")
    sub = parser.add_subparsers(dest="command", required=True)
    for cmd in ("status", "verify", "unpack"):
        sub.add_parser(cmd)
    sub.add_parser("query").add_argument("text")
    reg = sub.add_parser("record")
    reg.add_argument("stage")
    reg.add_argument("file")
    reg.add_argument("--note", default="")
    args = parser.parse_args()
    try:
        result = {
            "status": lambda: status(ROOT),
            "verify": lambda: inspect(ROOT),
            "unpack": lambda: unpack(ROOT),
            "query": lambda: inspect(ROOT, query=args.text),
            "record": lambda: record(ROOT, args.stage, args.file, args.note),
        }[args.command]()
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, zipfile.BadZipFile) as e:
        parser.exit(1, str(e) + "\n")


if __name__ == "__main__":
    main()

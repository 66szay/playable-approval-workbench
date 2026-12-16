"""Local library maintenance. All commands operate on explicit, checked paths."""

from collections import Counter
from pathlib import Path
from hashlib import sha256
import base64
import shutil
import subprocess
import sys
import tempfile
import zipfile

from .pack import as_source, read_json, verify, summary, encode
from .projects import classify_runtime, inventory, ROUTES, load_manifest, ID


def checksum(p):
    h = sha256()
    with p.open("rb") as src:
        while data := src.read(2**20):
            h.update(data)
    return h.hexdigest()


def catalog(root, deep=False):
    data = []
    for p in sorted((root / "knowledge-center/libraries").glob("*.playkb.zip")):
        try:
            d = load_manifest(p)
            r = verify(p) if deep else summary(d)
            r.update(
                path=p.relative_to(root).as_posix(),
                bytesOnDisk=p.stat().st_size,
                verification="content" if deep else "manifest",
                engine=d.get("engine", "mixed"),
            )
        except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as exc:
            r = {"path": p.name, "error": str(exc)}
        data.append(r)
    return data


def install(root, source):
    report = verify(source)
    if not ID.fullmatch(report["id"]):
        raise ValueError("安装需要英文、数字、横线或下划线的库标识")
    directory = root / "knowledge-center/libraries"
    if not directory.resolve().is_relative_to(root.resolve()):
        raise ValueError("安装路径超出本地管线")
    directory.mkdir(parents=True, exist_ok=True)
    for row in catalog(root):
        if row.get("id") == report["id"]:
            if row["manifestSha256"] == report["manifestSha256"]:
                verify(root / row["path"])
                return dict(result="unchanged", path=row["path"], id=report["id"])
            raise ValueError("相同标识已有不同内容。请先归档旧版本或另建库标识。")
    dest = directory / (report["id"] + ".playkb.zip")
    if dest.exists():
        raise ValueError("当前库文件已存在")
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        staging = Path(tmp) / "library.zip"
        shutil.copyfile(source, staging)
        if checksum(staging) != checksum(source):
            raise ValueError("校验失败")
        staging.rename(dest)
    return dict(result="installed", path=dest.relative_to(root).as_posix(), id=report["id"])


def archive_library(root, identity):
    rows = [v for v in catalog(root) if v.get("id") == identity]
    if len(rows) != 1:
        raise ValueError("请指定唯一的本地库标识")
    src = as_source(root, rows[0]["path"])
    verify(src)
    dest = (
        root / "knowledge-center/private/versions" / (identity + "-" + checksum(src)[:12] + ".playkb.zip")
    )
    if not ID.fullmatch(identity) or not dest.resolve().is_relative_to(root.resolve()):
        raise ValueError("无效的标识")
    if dest.exists():
        raise ValueError("历史副本已存在，保留两处文件")
    dest.parent.mkdir(parents=True, exist_ok=True)
    src.rename(dest)
    return {"archived": str(dest), "restore": 'install --source "' + str(dest) + '"'}


def lookup(root, value):
    if not value:
        raise ValueError("请指定 --library 路径或库标识")
    p = Path(value)
    if p.is_file():
        return p.resolve()
    matches = [row for row in catalog(root) if value in (row.get("id"), row.get("name"))]
    if len(matches) != 1:
        raise ValueError("本机库不存在或不唯一 " + value)
    return root / matches[0]["path"]


def change_report(before, after):
    a, b = load_manifest(before), load_manifest(after)

    def records(data):
        return {(row["project"], row["path"]): row for row in data["files"]}

    left, right = records(a), records(b)
    changes = {}
    for k in ("added", "changed", "removed", "metadata"):
        changes[k] = []
    for pid, path in sorted(set(left) | set(right)):
        l, r = left.get((pid, path)), right.get((pid, path))
        if l == r:
            continue
        key = (
            "removed"
            if not r
            else "added"
            if not l
            else "changed"
            if l.get("sha256") != r.get("sha256")
            else "metadata"
        )
        changes[key].append([pid, path])
    old = {r["id"]: r for r in a["entries"]}
    new = {r["id"]: r for r in b["entries"]}
    return {
        "before": a["id"],
        "after": b["id"],
        "counts": {k: len(rows) for k, rows in changes.items()},
        "entryChanges": sorted(k for k in set(old) | set(new) if old.get(k) != new.get(k)),
        **changes,
    }


def audit(root):
    libraries = catalog(root, True)
    issues = [r for r in libraries if "error" in r]
    providers = {}
    for key, route in ROUTES.items():
        path = root / route["provider"]
        required = {
            "html": ["SKILL.md", "scripts/init_project.py", "assets/project-template"],
            "team-html": [
                "workflow.py",
                "README.md",
                ".agents/skills/playable-html/scripts/init_project.py",
                "tools/reference.py",
            ],
            "cocos": ["workflow.py", "README.md", "SKILL.md", "assets/production-records.template.json"],
        }[key]
        missing = [r for r in required if not (path / r).exists()]
        providers[key] = {"path": route["provider"], "missing": missing}
        if missing:
            issues.append({"provider": key, "missing": missing})
    ids = Counter(r.get("id") for r in libraries)
    issues.extend({"duplicateID": v} for v, c in ids.items() if c > 1)
    return {
        "format": "knowledge-center-audit",
        "version": 1,
        "libraries": libraries,
        "providers": providers,
        "issues": issues,
    }


def project_index(root):
    rows = []
    for base in [root / "projects", root / "html-playable-workflow/projects"]:
        if not base.exists():
            continue
        for folder in sorted(base.iterdir()):
            if not folder.is_dir() or folder.is_symlink() or folder.name.startswith("."):
                continue
            if getattr(folder, "is_junction", lambda: False)():
                continue
            files = list(inventory(folder))
            engine, reason, creator = classify_runtime(folder, files)
            if base != root / "projects" and engine == "html":
                engine = "team-html"
            rows.append(
                dict(
                    path=folder.relative_to(root).as_posix(),
                    name=folder.name,
                    engine=engine,
                    reason=reason,
                    creator=creator,
                    files=len(files),
                    byKind=dict(Counter(p.suffix.lower() for _, p in files)),
                )
            )
    return {
        "projects": rows,
        "engines": dict(Counter(r["engine"] for r in rows)),
        "verification": "inventory-only",
    }


def attach_posters(builder, folder):
    rendered = read_json(folder / "covers.json")
    if rendered["id"] != builder.doc["id"]:
        raise ValueError("封面与库标识不符")
    reports = []
    for r in rendered["results"]:
        e = builder.entries.get(r["id"])
        if not e or not e.get("file") and not e.get("preview"):
            continue
        if r.get("error"):
            reports.append({"id": e["id"], "reason": r["error"]})
            continue
        original = r.get("originalDigest")
        if original and original != poster_key(builder.files, builder.entries, e):
            raise ValueError("封面对应的源件已变更，请重新生成预览 " + r["id"])
        path = as_source(folder, r["file"])
        data = path.read_bytes()
        if sha256(data).hexdigest() != r["sha256"] or len(data) > 400000:
            raise ValueError("封面不匹配 " + r["id"])
        kind = "png" if data.startswith(b"\x89PNG\r\n\x1a\n") else "webp"
        if kind == "webp" and not (data[:4] == b"RIFF" and data[8:12] == b"WEBP"):
            raise ValueError("无效封面")
        e["poster"] = "data:image/" + kind + ";base64," + base64.b64encode(data).decode()
    builder.doc["provenance"]["renderedCovers"] = sum("poster" in e for e in builder.entries.values())
    return reports


def poster_key(files, entries, e):
    refs = set(e.get("files", []))
    for member in e.get("members", []):
        refs.update(entries[member].get("files", []))
    return sha256(
        encode([e.get("preview"), sorted(files[f].get("sha256") or "" for f in refs)])
    ).hexdigest()


def create_game(root, workspace, slug):
    """Optional explicit dispatch to the local production tools, never to an imported script."""
    from .project_runner import package

    info, library = package(workspace)
    verified = verify(library)
    if verified["id"] != info.get("library"):
        raise ValueError("所选知识库和工作流标识不符")
    if not ID.fullmatch(slug):
        raise ValueError("游戏标识需为英文、数字、横线或下划线")
    engine = info["engine"]
    if engine not in ROUTES or info.get("provider") != ROUTES[engine]["provider"]:
        raise ValueError("工作流入口不匹配")
    provider = root / ROUTES[engine]["provider"]
    if not provider.resolve().is_relative_to(root):
        raise ValueError("工作流路径无效")
    target = (provider if engine == "team-html" else root) / "projects" / slug
    if target.exists() or not target.resolve().is_relative_to(root):
        raise ValueError("已有项目或目标无效，拒绝覆盖")
    python = [sys.executable, "-B", "-X", "utf8"]
    if engine == "html":
        cmd = python + [str(provider / "scripts/init_project.py"), "--project", str(target)]
    elif engine == "team-html":
        cmd = python + [str(provider / "workflow.py"), "new", slug]
    else:
        # The Cocos provider expects an existing Creator project. Prepare its
        # independent design/review workspace and native records, never fake
        # a serialized scene, package version or engineering approval.
        template = provider / "assets/production-records.template.json"
        if not template.is_file():
            raise ValueError("缺少 Creator 开发记录模板")
        target.mkdir(parents=True)
        for directory in ("design", "reviews", "evidence"):
            (target / directory).mkdir()
        shutil.copyfile(template, target / "design/production-records.template.json")
        cmd = None
    if cmd:
        result = subprocess.run(
            cmd, cwd=provider, capture_output=True, text=True, encoding="utf8", errors="replace"
        )
        if result.returncode:
            raise ValueError("建项工具未能完成 · " + (result.stderr or result.stdout)[-900:])
        if not target.is_dir():
            raise ValueError("建项工具没有生成目标工程")
    link = target / "knowledge-inputs"
    link.mkdir()
    for name in ["knowledge.playkb.zip", "workflow.json", "README.md"]:
        if (workspace / name).is_file():
            shutil.copyfile(workspace / name, link / name)
    shutil.copyfile(Path(__file__).with_name("project_runner.py"), link / "workflow.py")
    for name in ["需求.md", "selection.json"]:
        p = workspace / "design" / name
        if p.is_file():
            (link / "design").mkdir(exist_ok=True)
            shutil.copyfile(p, link / "design" / name)
    return dict(
        engine=engine,
        project=str(target),
        provider=str(provider),
        state="planning-only" if engine == "cocos" else "template-only",
        inputs=str(link),
    )

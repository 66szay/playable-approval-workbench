"""Analyze project trees, take a selection with dependencies, and create independent workspaces."""

from __future__ import annotations
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import posixpath
from urllib.parse import unquote
import tempfile
import zipfile

from .pack import Builder, MAX_TOTAL, blob_path, distinct, key, read_json, save_json, validate, verify
from .catalog import add_project_groups, link_assets, read_data, scene_layout, NAMES
from . import project_runner
from .inline import inline_sources

ROUTES = read_json(Path(__file__).with_name("routes.json"))
EXCLUDE = {
    "node_modules",
    "library",
    ".git",
    "temp",
    "cache",
    "logs",
    "build",
    "builds",
    ".codex",
    ".venv",
    "private",
    "__pycache__",
    "coverage",
    "references",
    ".workflow",
    "knowledge-center",
    "credentials",
}
ALLOWED = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".bmp",
    ".webp",
    ".avif",
    ".mov",
    ".wav",
    ".ogg",
    ".mp3",
    ".webm",
    ".mp4",
    ".m4a",
    ".opus",
    ".flac",
    ".scene",
    ".prefab",
    ".mtl",
    ".effect",
    ".vert",
    ".frag",
    ".anim",
    ".clip",
    ".fbx",
    ".glb",
    ".gltf",
    ".obj",
    ".txt",
    ".json",
    ".meta",
    ".atlas",
    ".skel",
    ".fnt",
    ".ttf",
    ".woff",
    ".woff2",
    ".otf",
    ".plist",
    ".bin",
    ".js",
    ".ts",
    ".tsx",
    ".lua",
    ".cs",
    ".xml",
    ".csv",
    ".md",
    ".mjs",
    ".cjs",
    ".html",
    ".htm",
    ".css",
    ".yml",
    ".yaml",
}
SECRET = re.compile(
    r"^(?:secrets?|auth|token|passwords?|credentials?|private[-_]?key|service[-_]?account|npm-shrinkwrap|package-lock)\b",
    re.I,
)
ID = re.compile("[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}")

SECONDARY = {
    "evidence",
    "reports",
    "review",
    "reviews",
    "tests",
    "test",
    "captures",
    "comparisons",
    "delivery",
    "variants",
    "snapshots",
    "qa",
}


def inventory(project, include_evidence=False):
    if project.is_file():
        if (
            project.suffix.lower() not in ALLOWED
            or project.name.startswith(".")
            or SECRET.match(project.name)
        ):
            raise ValueError("请选择目录、HTML 或支持的源码/资产")
        yield project.name, project
        return
    for folder, subdirs, files in os.walk(project):
        base = Path(folder)
        subdirs[:] = sorted(
            n
            for n in subdirs
            if not n.startswith(".")
            and n.lower() not in EXCLUDE
            and (base != project or include_evidence or n.lower() not in SECONDARY)
            and not (base / n).is_symlink()
            and not getattr(base / n, "is_junction", lambda: False)()
        )
        for name in sorted(files):
            path = base / name
            if name.startswith(".") or SECRET.match(name) or path.suffix.lower() not in ALLOWED:
                continue
            if path.is_symlink():
                continue
            yield path.relative_to(project).as_posix(), path


def classify_runtime(root, files):
    creator = None
    signature = None
    builds = []
    for rel, p in files:
        if rel.split("/")[0].casefold() in SECONDARY:
            continue
        if rel == "package.json":
            try:
                package = read_json(p)
                creator = package.get("creator") or package.get("creatorVersion")
                if creator:
                    signature = "package.json · creator"
            except (ValueError, AttributeError):
                pass
        if p.suffix.lower() in {".scene", ".prefab"} and not signature:
            signature = rel
        if p.suffix.lower() in {".htm", ".html"}:
            builds.append((rel, p))
    team = (root / "playable.build.json").is_file() and (
        "html-playable-workflow" in root.parts or (root / ".workflow").is_dir()
    )
    if not signature:
        for rel, p in sorted(builds, key=lambda pair: (pair[0].count("/"), pair[0])):
            with p.open("rb") as h:
                if re.search(
                    rb'cocos[- ]?creator|Cocos3dGameContainer|cocos-js/_virtual_cc|cc\.director|cc\.game\.run|System\.register\(["\x27]cc["\x27]',
                    h.read(8 * 1024 * 1024),
                    re.I,
                ):
                    signature = rel + " · Creator runtime"
                    break
    return (
        ("cocos" if signature else "team-html" if team else "html"),
        signature or "HTML / 资产目录",
        creator,
    )


def workflow(name, engine, brief=""):
    if engine not in ROUTES:
        raise ValueError("请指定 html、team-html 或 cocos")
    route = ROUTES[engine]
    return dict(
        format="playable-workflow",
        version=1,
        name=name,
        engine=engine,
        provider=route["provider"],
        steps=route["steps"],
        brief=brief,
    )


def analyze(project, name=None, identity=None, engine="auto", brief="", include_evidence=False):
    root = Path(project).resolve(strict=True)
    if not root.is_file() and (root.parent == root or not root.is_dir()):
        raise ValueError("请指定具体项目")
    rows = list(inventory(root, include_evidence))
    if not rows:
        raise ValueError("没有找到可读取的项目文件")
    detected, reason, creator = classify_runtime(root, rows)
    runtime = detected if engine == "auto" else engine
    identity = identity or "project-" + key(root.name)
    if not ID.fullmatch(identity):
        raise ValueError("项目 ID 仅支持英文、数字、横线和下划线")
    name = name or root.stem
    b = Builder(identity, name, runtime)
    b.project(
        identity, name, engine=runtime, sourceKind="project", verification="static-only", creator=creator
    )
    b.doc["workflow"] = workflow(name, runtime, brief)
    b.doc["provenance"] = {
        "source": "本机项目分析",
        "detected": detected,
        "basis": reason,
        "rights": "目标工程使用前需复核来源、依赖和使用范围。",
    }
    embedded = 0
    for rel, path in rows:
        if not root.is_file() and not path.resolve().is_relative_to(root):
            raise ValueError("文件超出项目目录")
        kind = (
            "workflow"
            if rel.startswith(("design/", "plans/", "reviews/")) and rel.endswith(".md")
            else None
        )
        parent = b.file(identity, rel, path, state="candidate", section=kind)
        if path.suffix.lower() in {".htm", ".html"} and path.stat().st_size <= 32 * 1024**2:
            for media, raw, offset in inline_sources(path.read_bytes()):
                b.file(
                    identity, rel + ".media/" + media, raw, state="candidate", origin=parent, offset=offset
                )
                embedded += 1
                if len(b.files) > 50000:
                    raise ValueError("文件数量超出限制，请拆分工程")
    if (
        sum(v["size"] for v in {f["sha256"]: f for f in b.files.values() if not f.get("missing")}.values())
        > MAX_TOTAL
    ):
        raise ValueError("项目超过 1 GiB，建议按源目录拆分")
    index, uuid = link_assets(b)
    missing = []
    for fid, f in b.files.items():
        path = f["path"]
        if f.get("missing"):
            continue
        if path.lower().endswith((".scene", ".prefab", ".anim", ".mtl", ".gltf")):
            data = read_data(b, fid)
            links = set(f.get("links", []))
            if isinstance(data, dict) and path.lower().endswith(".gltf"):
                for obj in [*data.get("images", []), *data.get("buffers", [])]:
                    uri = obj.get("uri", "")
                    if not uri or uri.startswith("data:"):
                        continue
                    target = posixpath.normpath(posixpath.join(posixpath.dirname(path), unquote(uri)))
                    other = index.get((identity, target.casefold()))
                    if other:
                        links.add(other)
                    else:
                        missing.append({"file": path, "dependency": uri})
            if data:
                for uid in sorted(set(re.findall(r'"__uuid__":\s*"([^"@]+)', json.dumps(data)))):
                    ref = uuid.get((identity, uid))
                    if ref:
                        links.add(ref)
                    else:
                        missing.append({"file": path, "dependency": uid})
            if links:
                f["links"] = sorted(links)
        if path.lower().endswith(".scene"):
            for label, layers in scene_layout(b, fid, uuid).items():
                kind = (
                    "guide"
                    if "Guide" in label
                    else "settlement"
                    if label in ("GameWin", "GameFail")
                    else "hud"
                )
                files = distinct(row.get("file") for row in layers)
                if not files:
                    continue
                b.entry(
                    "layout-" + key(fid, label),
                    identity,
                    kind,
                    label + " · " + Path(path).stem,
                    files=files,
                    members=["a-" + i for i in files if "a-" + i in b.entries],
                    state="candidate",
                    summary="识别的 UI 静态布局。采用 720 × 1280 设计坐标参考，需在原工程复核适配。",
                    preview={"type": "layout", "layers": layers, "area": [0, 0, 720, 1280], "scene": path},
                )
    add_project_groups(b)
    b.doc["analysis"] = {
        "verification": "static-only",
        "scriptCount": sum(e["kind"] in ("sdk", "script") for e in b.entries.values()),
        "unresolved": missing[:1500],
        "unresolvedCount": len(missing),
        "detectedEngine": detected,
        "override": detected != runtime,
        "embedded": embedded,
        "includeEvidence": include_evidence,
        "skippedLarge": [v["path"] for v in b.warnings],
    }
    return b


def load_manifest(archive):
    with zipfile.ZipFile(archive) as z:
        if z.getinfo("knowledge.json").file_size > 48 * 1024 * 1024:
            raise ValueError("知识库清单超限")
        doc = json.loads(z.read("knowledge.json"))
    validate(doc)
    return doc


def match(doc, project=None, kind=None, text=None, ids=()):
    projects = {p["id"]: p for p in doc["projects"]}
    files = {v["id"]: v for v in doc["files"]}
    terms = (text or "").casefold().split()
    for entry in doc["entries"]:
        if ids and entry["id"] not in ids:
            continue
        if project and project not in (entry["project"], projects[entry["project"]]["name"]):
            continue
        if kind and kind not in (entry["kind"], NAMES.get(entry["kind"])):
            continue
        f = files.get(entry.get("file"), {})
        value = " ".join(
            str(x)
            for x in (
                entry["id"],
                entry["title"],
                entry.get("tags"),
                entry.get("summary"),
                entry.get("search"),
                entry.get("userNote"),
                f.get("path"),
                f.get("sha256"),
                f.get("uuid"),
                projects[entry["project"]]["name"],
            )
        ).casefold()
        if all(t in value for t in terms):
            yield entry


def dependencies(row):
    entries = set(row.get("members", []))
    files = set(row.get("files", []))
    for k in ("file", "thumb"):
        if row.get(k):
            files.add(row[k])
    preview = row.get("preview") or {}
    if preview.get("atlas"):
        files.add(preview["atlas"])
    for layer in preview.get("pages", []) + preview.get("layers", []):
        if layer.get("file"):
            files.add(layer["file"])
        if layer.get("skeleton"):
            entries.add(layer["skeleton"])
    for emitter in preview.get("emitters", []):
        if emitter.get("texture", {}).get("file"):
            files.add(emitter["texture"]["file"])
    for track in preview.get("tracks", []):
        files.update(v["file"] for v in track.get("frames", []) if v and v.get("file"))
    return entries, files


def restricted_entries(doc):
    # Traverse reverse edges once, including cycles and cross-source knowledge cards.
    owners = {}
    blocked = set()
    for f in doc["files"]:
        key = ("file", f["id"])
        if f.get("missing") or f.get("state") in {"blocked", "missing"}:
            blocked.add(key)
        for ref in f.get("links", []):
            owners.setdefault(("file", ref), set()).add(key)
    for row in doc["entries"]:
        key = ("entry", row["id"])
        if row.get("state") in {"blocked", "missing"}:
            blocked.add(key)
        kids, files = dependencies(row)
        for ref in kids:
            owners.setdefault(("entry", ref), set()).add(key)
        for ref in files:
            owners.setdefault(("file", ref), set()).add(key)
    pending = list(blocked)
    while pending:
        for owner in owners.get(pending.pop(), ()):
            if owner not in blocked:
                blocked.add(owner)
                pending.append(owner)
    return {k for kind, k in blocked if kind == "entry"}


def subset(doc, rows, identity, name, engine, strict=True):
    files = {v["id"]: v for v in doc["files"]}
    entries = {v["id"]: v for v in doc["entries"]}
    keep = set()
    refs = set()
    pids = set()
    pending = [e["id"] for e in rows]
    if not pending:
        raise ValueError("查询未命中，未创建空选型库")
    while pending:
        eid = pending.pop()
        if eid in keep:
            continue
        row = entries[eid]
        if strict and row.get("state") in {"blocked", "missing"}:
            raise ValueError("选区含不可复用条目 " + row["title"])
        keep.add(eid)
        pids.add(row["project"])
        children, linked = dependencies(row)
        pending.extend(children)
        refs.update(linked)
    pending = list(refs)
    while pending:
        file = files[pending.pop()]
        if strict and (file.get("missing") or file.get("state") in ("blocked", "missing")):
            raise ValueError("选区含不可复用文件 " + file["path"])
        pids.add(file["project"])
        for fid in file.get("links", []):
            if fid not in refs:
                pending.append(fid)
                refs.add(fid)
    out = Builder(identity, name, engine)
    out.projects = {p["id"]: p for p in doc["projects"] if p["id"] in pids}
    out.entries = {k: e for k, e in entries.items() if k in keep}
    out.files = {k: f for k, f in files.items() if k in refs}
    out.doc["provenance"] = {
        "library": doc["id"],
        "sourceName": doc["name"],
        "revision": doc.get("provenance", {}).get("revision"),
        "rights": doc.get("provenance", {}).get("rights"),
    }
    if engine in ROUTES:
        out.doc["workflow"] = workflow(name, engine)
    return out


def split(archive, out, identity, name, engine=None, strict=True, usable_only=False, **filters):
    doc = load_manifest(archive)
    selected = list(match(doc, **filters))
    if set(filters.get("ids", [])) - {e["id"] for e in selected}:
        raise ValueError("部分指定 ID 未匹配筛选条件")
    skipped = []
    if usable_only:
        if not strict:
            raise ValueError("归档不能与筛除受限条目同时使用")
        restricted = restricted_entries(doc)
        skipped = [
            dict(id=e["id"], title=e["title"], reason="拒用、仅索引或依赖受限")
            for e in selected
            if e["id"] in restricted
        ]
        selected = [e for e in selected if e["id"] not in restricted]
        if not selected:
            raise ValueError("没有可用的选型，未创建空库")
    if not engine and doc.get("engine") not in ROUTES:
        sources = {r["project"] for r in selected}
        types = set()
        for p in doc["projects"]:
            if p["id"] not in sources:
                continue
            text = str(p.get("engine", "")).casefold()
            if text in ROUTES:
                types.add(text)
            elif re.match(r"^[23]\.\d+(?:\.\d+)?$", text) or "cocos" in text:
                types.add("cocos")
            elif "html" in text:
                types.add("html")
        if len(types) == 1:
            engine = next(iter(types))
    builder = subset(doc, selected, identity, name, engine or doc.get("engine", "mixed"), strict)
    builder.warnings.extend(skipped)
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(archive) as z:
        for digest, size in validate(builder.manifest()).items():
            item = z.getinfo(blob_path(digest))
            if item.file_size != size:
                raise ValueError("文件体积不一致")
            path = Path(tmp) / digest
            path.write_bytes(z.read(item))
            builder.blobs[digest] = path
        return builder.write(out)


def create_project(archive, dest, engine=None, name=None, brief="", unpack=True):
    """Build a portable project package next to, never inside, an existing workspace."""
    if dest.exists():
        raise ValueError("目录已存在，拒绝覆盖 " + str(dest))
    verify(archive)
    doc = load_manifest(archive)
    engine = engine or doc.get("engine")
    name = name or doc["name"]
    brief = brief or doc.get("workflow", {}).get("brief", "")
    route = workflow(name, engine, brief)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        stage = Path(tmp) / "project"
        stage.mkdir()
        local = stage / "knowledge.playkb.zip"
        shutil.copyfile(archive, local)
        route.update(library=doc["id"], librarySha256=sha256(local.read_bytes()).hexdigest())
        save_json(stage / "workflow.json", route)
        shutil.copyfile(Path(project_runner.__file__), stage / "workflow.py")
        for directory in ("design", "evidence", "records"):
            (stage / directory).mkdir()
        listing = [
            {
                "id": r["id"],
                "title": r["title"],
                "kind": r["kind"],
                "state": r.get("state"),
                "project": r["project"],
            }
            for r in doc["entries"]
        ]
        save_json(stage / "design/selection.json", listing)
        (stage / "design/需求.md").write_text(
            "# " + name + "\n\n" + (brief or "待补充项目目标、输入和验收要求。") + "\n", encoding="utf8"
        )
        (stage / "README.md").write_text(
            "# "
            + name
            + " · "
            + ROUTES[engine]["name"]
            + "\n\n从 design/需求.md 和 design/selection.json 开始。用 python -X utf8 workflow.py status 查看阶段，verify 核对原件，query 关键词 检索。"
            "证据准备好后执行 python -X utf8 workflow.py record 阶段标识 证据相对路径。引用文件保留于 references，按需接入游戏。"
            "\n\n## 开发入口\n\n"
            + route["provider"]
            + "\n\n"
            + "\n".join("- " + n + " (" + i + ") · " + d for i, n, d in route["steps"])
            + "\n",
            encoding="utf8",
        )
        if unpack:
            project_runner.unpack(stage)
        report = project_runner.status(stage)
        project_runner.publish_directory(stage, dest)
    return report

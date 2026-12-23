"""Workbench 2.1 projects. project_versions.py is the upstream MIT writer (see WORKBENCH-LICENSE)."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import tempfile
from zipfile import BadZipFile, ZipFile
import zlib

from . import build, project_versions as versions

# Match the workbench's buildFiles directory exclusions, including native Creator output trees.
IGNORED_DIRS = {
    ".git", ".workbench", "验收", "交付包", "history", "archive", "snapshots", "stage-previews",
    "temp", "qa", "evidence", "reports", "tests", "src", "assets", "inbox", "node_modules",
    "tools", "test", "report", "scripts", "docs", "references", "authoring", "web-desktop",
    "web-mobile", "showcase", "reviews", "review", "comparisons", "library", "settings", "profiles",
    "cache", ".cache", "extensions", "vendor", "logs", ".creator", ".venv", "private", "打包结果",
    "__macosx", "__pycache__", "coverage", "knowledge-center",
}


def ignored(name: str) -> bool:
    return name.lower() in IGNORED_DIRS or bool(re.fullmatch("试玩参考-[a-f0-9]{20}", name, re.I))


def linked(path: Path) -> bool:
    return path.is_symlink() or bool(getattr(path, "is_junction", lambda: False)())


def require(ok, message: str) -> None:
    if not ok:
        raise ValueError("WB_PROJECT: " + message)


def read_json(path: Path) -> dict:
    obj = json.loads(path.read_text("utf-8-sig"), object_pairs_hook=build.unique_fields)
    require(isinstance(obj, dict), f"配置必须是对象 · {path.name}")
    return obj


def entry(root: Path, expected: str | None = None) -> Path:
    """Resolve the launcher's managed entry. A CLI value asserts this binding, never redirects it."""
    root = root.resolve()
    profile = build.local_path(root, "build.json")
    opts = read_json(profile) if profile.exists() else {}
    require(not opts.keys() - {"entry", "checks"} and isinstance(opts.get("checks", []), list),
            "工作台托管 build.json 仅接受 entry 和 checks，不能嵌入构建命令")
    name = opts.get("entry") or ("dist/index.html" if (root / "dist/index.html").is_file() else "index.html")
    target = validate_entry(root, name)
    if expected is not None:
        require(target == build.local_path(root, expected),
                f"工作台绑定 {name} 与请求的 {expected} 冲突，请核对实际会话和 build.json")
    return target


def validate_entry(root: Path, name: str) -> Path:
    target = build.local_path(root, name)
    parts = target.relative_to(root).parts
    require(not any(ignored(p) or p.lower() == "tmp" for p in parts[:-1])
            and target.suffix.lower() in {".htm", ".html"}
            and not re.search(r"\.(stage|standalone)\.html?$", target.name, re.I),
            f"入口必须是可扫描的完整 HTML · {name}")
    return target


def extra_previews(root: Path, target: Path, doc: dict) -> list[str]:
    """Flag only recognized playables. Don't treat a readme, report or unrelated ZIP as a game."""
    known = {p["sha256"] for v in doc["versions"] for p in v["packages"]}
    found = []
    for parent, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = [name for name in dirs if not ignored(name) and not linked(Path(parent) / name)]
        for name in files:
            path = Path(parent) / name
            if (path == target or path.suffix.lower() not in {".html", ".htm", ".zip"} or
                    re.search(r"\.(stage|standalone)\.html?$|\.(playproj|playkb)\.zip$", name, re.I) or
                    linked(path) or path.stat().st_size > versions.LIMIT):
                continue
            if path.suffix.lower() == ".zip":
                if package_digest(path) in known:
                    found.append(path.relative_to(root).as_posix())
                continue
            data = path.read_bytes()
            if (build.digest(data) in known or b'id="playable-workbench"' in data or
                    b"Cocos3dGameContainer" in data or b"playableReviewScene" in data):
                found.append(path.relative_to(root).as_posix())
    return sorted(found)


def package_digest(path: Path) -> str | None:
    if path.suffix.lower() != ".zip":
        return build.digest(path.read_bytes())
    try:
        with ZipFile(path) as archive:
            entries = archive.infolist()
            if len(entries) == 1 and entries[0].file_size <= versions.LIMIT and not archive.comment:
                item = entries[0]
                if (not item.comment and item.filename.lower().endswith((".html", ".htm"))
                        and not item.flag_bits & 1 and item.compress_type in {0, 8}):
                    return build.digest(archive.read(item))
    except (BadZipFile, zlib.error, RuntimeError, EOFError):
        pass
    return None


def require_full(data: bytes) -> None:
    require(0 < len(data) <= versions.LIMIT, "入口为空或超出工作台版本上限")
    text = data.decode("utf-8-sig")
    require(re.search(r"<[a-zA-Z]", text) and not re.search(
        r"""<meta\b[^>]*\bname\s*=\s*["']?(?:playable-stage-link|playable-review-version)\b""",
        text, re.I), "不能登记阶段快捷页或工作台自身")
    declarations = re.findall(
        r"""<script\b[^>]*\bid\s*=\s*["']playable-stages["'][^>]*>([^<]*)</script\s*>""", text, re.I)
    require(len(declarations) <= 1, "阶段清单重复")
    if declarations:
        spec = json.loads(declarations[0], object_pairs_hook=build.unique_fields)
        require(isinstance(spec, dict) and not spec.get("defaultStage"), "不可用单阶段包替换完整入口")
        from .stages import validate
        validate(spec)


def atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # The scanner can see .staging-*/index.html even during a short rename.
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False) as stream:
        tmp = Path(stream.name)
        try:
            stream.write(data)
            stream.close()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def contents(path: Path) -> bytes | None:
    return path.read_bytes() if path.exists() else None


def current(doc: dict) -> dict | None:
    for version in doc["versions"]:
        for item in version["packages"]:
            if item["id"] == doc["current"]:
                return dict(versionId=version["id"], seq=version["seq"], parentId=version["parentId"],
                            branch=version["branch"], title=version["title"], packageId=item["id"],
                            sha256=item["sha256"], source=version["source"])
    return None


def engine(root: Path, doc: dict) -> str:
    declared = doc["engine"]
    require(declared in {"auto", "html", "team-html", "cocos"}, "未知的工作台运行时")
    if build.local_path(root, "cocos-web.json").is_file():
        require(declared in {"auto", "cocos"}, "Cocos Web 工程与工作台 HTML 绑定冲突")
        return "cocos"
    package = build.local_path(root, "package.json")
    creator = (package.is_file() and bool({"creator", "creatorVersion"} & read_json(package).keys())) or (
        (root / "assets").is_dir() and any((root / "assets").rglob("*.scene")))
    if creator:
        require(declared in {"auto", "cocos"}, "Creator 源工程与工作台 HTML 绑定冲突")
    elif (root / "playable.build.json").is_file():
        require(declared != "cocos", "纯 HTML 构建清单与工作台 Cocos 绑定冲突")
    return "cocos" if creator or declared == "cocos" else "html"


def guide(root: Path, kind: str) -> None:
    """Carry the workflow into a new external project. Never replace existing project instructions."""
    target = root / "AGENTS.md"
    if target.exists() or target.is_symlink():
        return
    tree = Path(__file__).resolve().parents[1]
    cli = f'python -B -X utf8 "{tree / "run.py"}"'
    pointer = ""
    prepare = ""
    if kind == "cocos" and (root / "settings/v2/packages/v2-local.json").is_file():
        prepare = ("本工程以 Creator 3.8.8 的 TS、场景、Prefab、材质、特效与 .meta 为准。"
                   "首次建场后禁止从样板重灌，编辑前重读最新文件，保留人工更改。"
                   f"新增资产后用 `{cli} creator-import .` 补齐元数据。"
                   "build 使用本地引擎和编译器，生成 build/web-mobile.zip 与工作台预览。")
    note = f"""# 简化试玩管线 v2

禁止调用 computer-use。优先使用脚本。{pointer}
在工程根执行 `{cli} status .`，核对会话 entry、当前包与父版本。只读需求不构建、不登记。
{prepare}
每次开发调整执行 `{cli} build . --parent 父版本ID --title "具体改动说明"`，空历史使用 root。随后执行 `{cli} verify .`。
只用 build.json 绑定的完整入口，历史由工作台管理，不手改生成物、清单和历史原件。临时验收包用后删除，按版本保留必要证据。
复测真实输入、点选、变换、显隐、历史恢复后继续操作和调参导出。未经授权不代审批或发布。
"""
    with target.open("x", encoding="utf8") as output:
        output.write(note)


def bind(root: Path, kind: str, expected: str | None = None) -> dict:
    """Explicit adoption, never invoked by a read-only check or an unbound build."""
    root = root.resolve(strict=True)
    require(root.is_dir() and kind == "cocos", "需要 Cocos 工程目录")
    require(not build.local_path(root, ".workbench/project.json").exists(), "工程已绑定，请使用 status")
    require(engine(root, {"engine": kind}) == kind, "项目类型不符")
    profile = build.local_path(root, "build.json")
    if expected and not profile.exists():
        # Binding a non-default entry must be an explicit one-time choice.
        selected = build.local_path(root, expected).relative_to(root).as_posix()
    else:
        selected = entry(root, expected).relative_to(root).as_posix()
    target = validate_entry(root, selected)
    if target.exists():
        require_full(target.read_bytes())
    if not profile.exists():
        with profile.open("xb") as handle:
            handle.write(versions.text({"entry": selected, "checks": []}))
    versions.create(root, root.name, kind, source="简化试玩管线 v2")
    if target.is_file():
        versions.register(root, [target], "接入前原件", "unknown", protect=True)
    guide(root, kind)
    return status(root)


def state(root: Path, expected: str | None = None) -> tuple[dict, bytes, Path]:
    target = entry(root, expected)
    require(build.local_path(root, ".workbench/project.json").is_file(),
            "未绑定工作台。新项目用 init，已有授权工程用 bind 明确接入")
    doc, manifest = versions.load(root)
    versions.verify(root)
    return doc, manifest, target


def status(root: Path, expected: str | None = None, history: bool = False) -> dict:
    root = root.resolve()
    doc, _, target = state(root, expected)
    base = current(doc)
    sha = build.digest(target.read_bytes()) if target.exists() else None
    aligned = sha == (base["sha256"] if base else None)
    result = dict(status=("matched" if base else "empty") if aligned else "mismatch",
                  projectId=doc["id"], engine=engine(root, doc), archived=doc["archived"],
                  entry=target.relative_to(root).as_posix(), sha256=sha, current=base,
                  aligned=aligned, versions=len(doc["versions"]), verified=True, extraPreviews=extra_previews(root, target, doc),
                  qa=("build/验收/" + sha[:12] if sha else None))
    if history:
        result["history"] = doc["versions"]
    return result


def sync(root: Path, expected: str | None = None) -> dict:
    """After a restore in Workbench only. Never replace a source file or an untracked edit."""
    from .iteration import iteration_lock
    root = root.resolve()
    with iteration_lock(root):
        return _sync(root, expected)


def _sync(root: Path, expected: str | None) -> dict:
    doc, manifest, target = state(root, expected)
    base = current(doc)
    if not base or doc["archived"]:
        raise ValueError("工作台无可用当前版本，或工程已归档")
    data = versions.keypath(root, base["sha256"]).read_bytes()
    require_full(data)
    previous = contents(target)
    if previous != data:
        known = {p["sha256"] for v in doc["versions"] for p in v["packages"]}
        receipt = build.local_path(root, target.with_name("build-manifest.json").relative_to(root).as_posix())
        old_receipt = contents(receipt)
        if previous is not None:
            require(build.digest(previous) in known and receipt.is_file() and
                    read_json(receipt)["output"]["sha256"] == build.digest(previous),
                    "原入口不是可识别的已留版生成物，保留现场")
        output = dict(path=target.relative_to(root).as_posix(), sha256=base["sha256"], bytes=len(data))
        restored = dict(schema_version=2, output=output, inputs=[], restoredVersion=base["versionId"])
        # No fabricated build or source identity. verify will require matching source inputs again.
        if old_receipt is not None:
            require(read_json(receipt).get("schema_version") == 2, "原入口清单无法识别，保留现场")
        require(versions.load(root)[1] == manifest and contents(target) == previous
                and entry(root, expected) == target and build.digest(data) == base["sha256"]
                and contents(receipt) == old_receipt, "同步前基线或入口变动")
        atomic(receipt, versions.text(restored))
        try:
            atomic(target, data)
        except OSError:
            if old_receipt is None:
                receipt.unlink(missing_ok=True)
            else:
                atomic(receipt, old_receipt)
            raise
    return {**status(root, expected), "source": "未改动源码，重新开发前须核对恢复版对应输入"}

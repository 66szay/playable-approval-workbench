"""Read-only, streaming ZIP64 preservation of the legacy pipeline and its provenance."""

import hashlib
import json
import os
from pathlib import Path
import tempfile
import zipfile
from collections import Counter

INCLUDE = (
    "knowledge-base",
    "modules",
    "source-projects",
    "projects/module-preview",
    "tools/cocos_kb/.local",
    "tools/cocos_kb/cocos_kb",
    "tools/cocos_kb/README.md",
    "tools/cocos_kb/cocos_kb_cli.py",
    "tools/cocos_kb/pyproject.toml",
    ".codex/skills/hope-knowledge-import",
    ".codex/skills/hope-knowledge-reuse",
    "tools/module_library.py",
    "tools/module_preview.py",
    "tools/module_preview_data.py",
    "tools/hope_kb.py",
    "tools/gameplay_handbook_query.py",
    "tools/sync_gameplay_handbook.py",
    "pipeline.json",
    "README.md",
)
SKIP = {".git", ".svn", "__pycache__", ".venv", "node_modules", ".mypy_cache", ".pytest_cache"}


def inventory(root):
    for section in INCLUDE:
        source = root / section
        if source.is_file():
            yield source
        elif source.is_dir():
            for folder, dirs, names in os.walk(source):
                dirs[:] = sorted(
                    d
                    for d in dirs
                    if d not in SKIP
                    and not (Path(folder) / d).is_symlink()
                    and not getattr(Path(folder) / d, "is_junction", lambda: False)()
                )
                for filename in sorted(names):
                    item = Path(folder) / filename
                    if not item.is_symlink() and item.is_file() and item.suffix != ".pyc":
                        yield item


def digest(source, dest=None):
    h = hashlib.sha256()
    while data := source.read(1024 * 1024):
        h.update(data)
        if dest:
            dest.write(data)
    return h.hexdigest()


def snapshot(root, out):
    root, out = Path(root).resolve(), Path(out).resolve()
    if out.exists():
        raise ValueError("请使用新文件名，保留历史快照")
    if any(out.is_relative_to(root / part) for part in INCLUDE):
        raise ValueError("快照必须放在归档范围之外")
    if (
        not (root / "knowledge-base/index/files.json").is_file()
        or not (root / "modules/index.json").is_file()
    ):
        raise ValueError("未找到来源知识库或模块索引")
    out.parent.mkdir(parents=True, exist_ok=True)
    manifest, sizes = {}, Counter()
    with tempfile.TemporaryDirectory(dir=out.parent) as temp:
        staging = Path(temp) / "snapshot.zip"
        with zipfile.ZipFile(staging, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=3) as z:
            for file in inventory(root):
                rel = file.relative_to(root).as_posix()
                if not file.resolve().is_relative_to(root):
                    raise ValueError("文件超出管线目录 " + rel)
                stat = file.stat()
                info = zipfile.ZipInfo.from_file(file, rel, strict_timestamps=False)
                if file.suffix.lower() not in {".png", ".mp4", ".mp3", ".webp", ".zip", ".jpg", ".ogg"}:
                    info.compress_type = zipfile.ZIP_DEFLATED
                with file.open("rb") as f, z.open(info, "w", force_zip64=stat.st_size > 2**30) as w:
                    sha = digest(f, w)
                if file.stat().st_mtime_ns != stat.st_mtime_ns:
                    raise ValueError("写入期间原件有变动 " + rel)
                manifest[rel] = sha
                sizes[rel.split("/")[0]] += stat.st_size
                if len(manifest) % 5000 == 0:
                    print("已归档", len(manifest), flush=True)
            z.writestr("snapshot-sha256.json", json.dumps(manifest, ensure_ascii=False, indent=1))
        report = verify(staging)
        report.update(bytes=sum(sizes.values()), sections=dict(sizes), archiveBytes=staging.stat().st_size)
        staging.rename(out)
    out.with_suffix(".verification.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding="utf8"
    )
    return report


def verify(file, compare=None):
    with zipfile.ZipFile(file) as z:
        records = json.loads(z.read("snapshot-sha256.json"))
        if (
            set(records) | {"snapshot-sha256.json"} != set(z.namelist())
            or len(z.namelist()) != len(records) + 1
        ):
            raise ValueError("归档清单不一致")
        for name, ref in records.items():
            with z.open(name) as f:
                if digest(f) != ref:
                    raise ValueError("归档字节不一致 " + name)
            if compare is not None:
                path = (compare / name).resolve()
                if not path.is_relative_to(compare.resolve()):
                    raise ValueError("路径越界 " + name)
                with path.open("rb") as f:
                    if digest(f) != ref:
                        raise ValueError("源文件与原始快照不同 " + name)
    return {"verifiedFiles": len(records), "scope": list(INCLUDE), "excludedCaches": sorted(SKIP)}

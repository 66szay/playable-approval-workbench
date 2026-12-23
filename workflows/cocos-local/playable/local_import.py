"""Additive Creator 3.8.8 source import. No editor, database, build or service needed."""
from __future__ import annotations

from hashlib import md5
import json
from pathlib import Path
import re
import struct
from uuid import uuid4

from . import build, cocos_assets, workspace
from .workspace import require

# Versions are the serialized sidecar formats, not the engine version.
_TYPES = {
    ".ts": ("typescript", "4.0.24"),
    ".scene": ("scene", "1.1.50"),
    ".prefab": ("prefab", "1.1.50"),
    ".mtl": ("material", "1.0.21"),
    ".effect": ("effect", "1.7.1"),
    ".glb": ("gltf", "2.3.14"),
    ".json": ("json", "1.0.3"),
}


def _sub_id(name: str) -> str:
    # AssetDB uses five characters of the UTF-8 display filename digest. The
    # extension is part of the name. This identifies sub-assets, not integrity.
    value = md5(name.encode("utf8"), usedforsecurity=False).hexdigest()
    return "".join(value[i] for i in (0, 6, 16, 25, 31))


def _meta(kind: str, version: str, uid: str) -> dict:
    files = [] if kind in ("gltf", "typescript", "directory") else [".json"]
    return dict(ver=version, importer=kind, imported=True, uuid=uid, files=files, subMetas={}, userData={})


def glb_meta(file: Path, raw: bytes, uid: str) -> dict:
    """Recreate the static GLB import map in glTF index order for a fresh asset identity."""
    stats = cocos_assets.validate_asset(".glb", raw)
    doc = json.loads(raw[20:20 + struct.unpack_from("<I", raw, 12)[0]], object_pairs_hook=build.unique_fields)
    require(not stats["images"] and not doc.get("textures"), f"本地 GLB 导入仅支持色块或顶点色，暂不支持内嵌贴图 · {file.name}")
    result = _meta(*_TYPES[".glb"], uid)
    finder: dict[str, list[str]] = dict(meshes=[], skeletons=[], textures=[], materials=[], scenes=[])
    result["userData"] = dict(imageMetas=[], assetFinder=finder,
                              lods=dict(enable=False, hasBuiltinLOD=False, options=[
                                  dict(screenRatio=.25, faceCount=1),
                                  dict(screenRatio=.125, faceCount=.25),
                                  dict(screenRatio=.01, faceCount=.1)]))
    children = result["subMetas"]
    for field, kind, suffix in (("meshes", "mesh", "mesh"), ("materials", "material", "material"),
                                ("scenes", "scene", "prefab")):
        group = doc.get(field) or ([{}] if field == "scenes" else [])
        for i, part in enumerate(group):
            stem = part.get("name") or (file.stem if len(group) == 1 else f"{kind}-{i}")
            require(isinstance(stem, str) and not re.search(r'[\\/:*?"<>|\x00-\x1f]', stem)
                    and stem.rstrip(" .") == stem, f"GLB 子资源名不可用 · {file.name}.{field}[{i}]")
            name = f"{stem}.{suffix}"
            key = _sub_id(name)
            require(key not in children, f"GLB 子资源名称或短 ID 重复，请重新命名后导入 · {file.name}/{name}")
            mesh = kind == "mesh"
            child = _meta("gltf-" + kind, "1.1.1" if mesh else "1.0.14", uid + "@" + key)
            child.update(name=name, displayName="", id=key, userData=dict(gltfIndex=i))
            if mesh:
                child["files"] = [".bin", ".json"]
                child["userData"]["triangleCount"] = sum(
                    doc["accessors"][prim.get("indices", prim["attributes"]["POSITION"])]["count"] // 3
                    for prim in part["primitives"])
            children[key] = child
            finder[field].append(child["uuid"])
    return result


def _assets(folder: Path):
    for item in sorted(folder.iterdir()):
        require(not workspace.linked(item), f"资源目录不允许链接或联接 · {item}")
        if item.name.startswith(".") or item.suffix.lower() == ".meta":
            continue
        require(item.is_dir() or item.is_file(), f"无效的资源类型 · {item}")
        yield item
        if item.is_dir():
            yield from _assets(item)


def _write_new(path: Path, raw: bytes) -> None:
    stream = path.open("xb")
    try:
        with stream:
            stream.write(raw)
    except OSError:
        if path.is_file() and not workspace.linked(path) and raw.startswith(path.read_bytes()):
            path.unlink()
        raise


def import_assets(root: Path) -> dict:
    """Only create absent .meta files. Validate before writing and roll back our own additions."""
    root = root.absolute()
    require(not any(workspace.linked(p) for p in (root, *root.parents)), f"工程目录不能使用链接 · {root}")
    root = root.resolve(strict=True)
    assets = build.local_path(root, "assets")
    require(assets.is_dir(), "请指定已有 assets 的原生工程")
    pending: list[tuple[Path, bytes]] = []
    sources: dict[Path, str] = {}
    seen: set[str] = set()
    for path in _assets(assets):
        relative = path.relative_to(root).as_posix()
        require(relative.casefold() not in seen, f"存在大小写重名的资源 · {relative}")
        seen.add(relative.casefold())
        target = build.local_path(root, relative + ".meta")
        if target.exists():
            require(target.is_file(), f"存在非文件元数据 · {target}")
            continue
        suffix = path.suffix.lower()
        uid = str(uuid4())
        if path.is_dir():
            info = _meta("directory", "1.2.0", uid)
        else:
            require(suffix in _TYPES, f"暂不支持创建该资源的元数据 · {relative}")
            if suffix == ".glb":
                require(path.stat().st_size <= cocos_assets.MAX_BYTES, f"GLB 超出导入大小限制 · {relative}")
                raw = path.read_bytes()
                sources[path] = build.digest(raw)
                info = glb_meta(path, raw, uid)
            else:
                info = _meta(*_TYPES[suffix], uid)
                if suffix == ".prefab":
                    info["userData"] = {"syncNodeName": path.stem}
        pending.append((target, (json.dumps(info, ensure_ascii=False, indent=2) + "\n").encode()))
    written: list[tuple[Path, bytes]] = []
    try:
        for target, payload in pending:
            require(build.local_path(root, target.relative_to(root).as_posix()) == target
                    and target.with_suffix("").exists(), f"资源在导入期间变化 · {target}")
            _write_new(target, payload)
            written.append((target, payload))
        for path, digest in sources.items():
            require(build.local_path(root, path.relative_to(root).as_posix()) == path
                    and build.digest(path.read_bytes()) == digest, f"导入中模型变化 · {path}")
    except (OSError, ValueError):
        for target, payload in reversed(written):
            if not any(workspace.linked(p) for p in (target, *target.parents)) and workspace.contents(target) == payload:
                target.unlink()
        raise
    return dict(status="imported", added=len(written), preserved=len(seen)-len(written),
                files=[path.relative_to(root).as_posix() for path, _ in written])

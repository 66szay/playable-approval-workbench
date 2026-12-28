"""Compile editor-owned assets. No scene authoring or data from a previous build is used here."""
from __future__ import annotations

import base64
import json
from pathlib import Path
from uuid import UUID

from . import (build, cocos, cocos_mobile, cocos_runtime, creator_project, fingerprint,
               local_effect, local_import, local_ts, workspace)
from .workspace import require

PROFILE = "settings/v2/packages/v2-local.json"
TEMPLATES = Path(__file__).with_name("local_web")
SHARED = Path(__file__).with_name("cocos_web")
PRIMITIVES = {"1263d74c-8167-4928-91a6-4e2672411f47@a804a": "box",
              "1263d74c-8167-4928-91a6-4e2672411f47@8abdc": "cylinder"}


def canonical(key: str) -> str:
    base, sep, suffix = cocos.uuid_key(key).partition("@")
    return str(UUID(hex=base)) + sep + suffix


def _table(path: Path) -> list:
    def normalize(row):
        data = build.unique_fields(row)
        if "__uuid__" in data:
            data["__uuid__"] = canonical(data["__uuid__"])
        return data

    return json.loads(path.read_bytes(), object_pairs_hook=normalize)


def _check(doc: list, models: dict, materials: dict, prefabs: dict, file: str) -> None:
    for row in doc:
        kind = row["__type__"]
        if kind == "cc.MeshRenderer":
            uid = (row.get("_mesh") or {}).get("__uuid__")
            require(uid in models, f"{file} · 仅支持内置基础体及已导入的静态 GLB 网格 · {uid}")
            for ref in row.get("_materials", []):
                if not ref:
                    continue
                mid = ref["__uuid__"]
                require(mid in materials or mid == "620b6bf3-0369-4560-837f-2a2c00b73c26",
                        f"{file} · 缺少或不支持的材质 · {mid}")
        if kind == "cc.PrefabInfo" and row.get("instance"):
            require(row["asset"]["__uuid__"] in prefabs, f"{file} · 未找到实际 Prefab 源文件")
        if kind == "cc.PrefabInstance":
            require(not any(row.get(k) for k in ("mountedComponents", "mountedChildren", "removedComponents")),
                    "本地构建暂不支持实例增删节点或组件，请在 Prefab 源文件修改")


def application(root: Path, *, offline: bool) -> tuple[dict, dict]:
    settings = workspace.read_json(build.local_path(root, PROFILE))
    require(settings.get("version") == 1 and settings.get("compiler") == "local-web"
            and settings.get("lock") == cocos_runtime.LOCK_SHA, "本地工程配置或引擎锁表不匹配")
    package = workspace.read_json(build.local_path(root, "package.json"))
    require(package["creator"]["version"] == "3.8.8", "需要 Creator 3.8.8 源工程")
    source = fingerprint.source_hashes(root)
    require(not (root/"cocos-web.json").exists() and not (root/"playable.build.json").exists(), "工程类型冲突")
    gate = cocos.Gate(root).run(inputs_only=True)
    require(gate["status"] == "passed", f"原生工程未通过校验 · {gate['findings'][:4]}")
    cache = cocos_runtime.ensure(offline=offline).parent
    cfg = workspace.read_json(root / creator_project.CONFIG)
    require(cfg.get("platform") == "web-mobile" and cfg.get("outputName") == "web-mobile"
            and not cfg.get("md5Cache") and not cfg.get("debug"), "需要关闭 MD5 和调试的 web-mobile 配置")
    entry = next((row for row in cfg["scenes"] if row["uuid"] == cfg["startScene"]), None)
    require(entry and entry["url"].startswith("db://assets/") and entry["url"].endswith(".scene"), "入口场景无效")
    assert entry is not None
    path = entry["url"][5:]
    require(path in source and workspace.read_json(root / (path + ".meta"))["uuid"] == entry["uuid"],
            "入口 Scene 资源标识不匹配")
    scene = _table(root/path)
    prefabs, files = {}, {}
    meshes: dict = {uid: dict(mesh=primitive) for uid, primitive in PRIMITIVES.items()}
    for key in source:
        if not key.startswith("assets/") or not key.endswith((".prefab", ".glb")):
            continue
        file = root / key
        meta = workspace.read_json(root/(key+".meta"))
        uid = canonical(meta["uuid"])
        if key.endswith(".prefab"):
            prefabs[uid] = _table(file)
        else:
            data = file.read_bytes()
            expected = local_import.glb_meta(file, data, uid)
            names = {s["name"]:s["uuid"] for s in meta["subMetas"].values() if s["importer"]=="gltf-mesh"}
            for index, sub in enumerate(expected["userData"]["assetFinder"]["meshes"]):
                label = expected["subMetas"][sub.split("@")[1]]["name"]
                require(label in names, f"GLB 与编辑器子资源名不匹配 · {key}/{label}")
                meshes[canonical(names[label])] = dict(mesh=uid, meshIndex=index)
            files[uid] = "data:model/gltf-binary;base64," + base64.b64encode(data).decode()
    paints = local_effect.compile_materials(root)
    for label, table in [(path,scene), *prefabs.items()]:
        _check(table, meshes, paints["materials"], prefabs, label)
    project = workspace.read_json(root/"settings/v2/packages/project.json")
    engine = workspace.read_json(root/"settings/v2/packages/engine.json")
    config = dict(name=package["name"], creatorGraph=True, scene=scene, prefabs=prefabs,
                  designs=project["general"]["designResolution"], meshes=meshes, models=list(files),
                  render={"hdr":bool(engine["macroConfig"].get("ENABLE_FLOAT_OUTPUT")), **settings["render"]},
                  levels=[], **paints)
    js = [SHARED/"materials.js", TEMPLATES/"paint.js", SHARED/"geometry.js", SHARED/"camera.js",
          SHARED/"effects.js", SHARED/"renderer.js", TEMPLATES/"components.js", TEMPLATES/"scene.js",
          TEMPLATES/"hud.js"]
    scripts = ["", *(file.read_text("utf8") for file in js),
               local_ts.compile_ts(root, cache, offline=offline), (TEMPLATES/"boot.js").read_text("utf8")]
    require(source == fingerprint.source_hashes(root), "编译期间源件发生变化")
    return dict(config=config, images=files, fields=[], css=(TEMPLATES/"base.css").read_text("utf8"),
                hashes=source, scripts=scripts), gate["summary"]


def compile_project(root: Path, *, offline: bool = False) -> tuple[dict[str, bytes], dict]:
    app, gate = application(root, offline=offline)
    files, meta = cocos_mobile.assemble(app)
    return files, dict(**meta, gate=gate, compiler="v2-local", version=creator_project.VERSION,
                       engineCommit=cocos_runtime.LOCK["engineCommit"], typescript=local_ts.VERSION)

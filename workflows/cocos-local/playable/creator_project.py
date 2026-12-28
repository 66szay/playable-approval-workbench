"""Initialize a portable 3.8.8 TS project from original art, GitHub templates and local importers."""
from __future__ import annotations

import json
from pathlib import Path
import re
import shutil
import tempfile
from uuid import uuid4

from . import build, cocos_runtime, local_import, local_ts, workspace
from .workspace import require

VERSION = "3.8.8"
SCENE = "assets/Scenes/Main.scene"
CONFIG = "buildConfig_web-mobile.json"
def put(file: Path, data) -> None:
    file.parent.mkdir(parents=True, exist_ok=True)
    with file.open("xb") as stream:
        stream.write((json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode())


def meta(file: Path, kind: str, version: str, key: str | None = None) -> None:
    put(Path(str(file) + ".meta"), dict(ver=version, importer=kind, imported=True,
                                      uuid=key or str(uuid4()), files=[] if kind in ("typescript","directory") else [".json"],
                                      subMetas={}, userData={}))


def _modules() -> dict:
    enabled = ("2d 3d affine-transform animation audio base custom-pipeline gfx-webgl gfx-webgl2 "
               "graphics intersection-2d mask particle physics-builtin primitive profiler rich-text "
               "skeletal-animation tween ui ui-skew").split()
    disabled = ("gfx-webgpu meshopt sorting-2d physics-ammo physics-cannon physics-physx physics-2d "
                "physics-2d-box2d physics-2d-box2d-wasm physics-2d-builtin physics-2d-box2d-jsb "
                "occlusion-query geometry-renderer debug-renderer particle-2d video webview websocket "
                "websocket-server terrain light-probe tiled-map vendor-google spine spine-3.8 spine-4.2 "
                "dragon-bones marionette procedural-animation custom-pipeline-post-process legacy-pipeline xr").split()
    options: dict[str, dict] = {key: {"_value": key in enabled} for key in enabled + disabled}
    options.update({"physics": {"_value": True, "_option": "physics-builtin"},
                    "render-pipeline": {"_value": True, "_option": "custom-pipeline"}})
    profile = dict(name="Playable 3D", cache=options, noDeprecatedFeatures=dict(value=False, version=""),
                   flags={}, includeModules=sorted(enabled))
    return {"__version__": "1.0.12", "modules": dict(configs=dict(defaultConfig=profile), globalConfigKey="defaultConfig"),
            "macroConfig": {"ENABLE_FLOAT_OUTPUT": True, "CUSTOM_PIPELINE_NAME": "Builtin"}}


def seed(root: Path, name: str, sample: Path | None = None) -> None:
    """Produce portable inputs, including the permanent entry UUID. No local Creator paths."""
    require(name.strip() and not re.search(r'[\x00-\x1f/\\:;]', name), "工程名称不合法")
    (root / "assets/Scripts").mkdir(parents=True)
    put(root / "package.json", dict(name=name, uuid=str(uuid4()), creator=dict(version=VERSION)))
    put(root / "tsconfig.json", {"extends": "./temp/tsconfig.cocos.json", "compilerOptions": {"strict": False}})
    settings = root / "settings/v2/packages"
    put(settings / "project.json", {"__version__": "1.0.6", "general": {"designResolution":
        dict(width=720, height=1280, fitWidth=True, fitHeight=True)}})
    put(settings / "engine.json", _modules())
    entry_id = str(uuid4())
    put(root / CONFIG, dict(platform="web-mobile", name="Playable", outputName="web-mobile",
                            buildPath="project://build", startScene=entry_id,
                            scenes=[dict(url="db://" + SCENE, uuid=entry_id)],
                            debug=False, sourceMaps=False, md5Cache=False,
                            packages={"web-mobile": dict(orientation="auto", useWebGPU=False)}))
    (root / ".gitignore").write_text("library/\nlocal/\ntemp/\nprofiles/\nbuild/\n", "utf8")
    require(sample is None, "仅支持通用原生工程")
    component = root / "assets/Scripts/GameController.ts"
    shutil.copyfile(Path(__file__).with_name("creator_starter") / component.name, component)
    meta(component, "typescript", "4.0.24")
    put(root / "design/initial-authoring.json", dict(sample="basic"))


TEMPLATES = {
    "default_file_content/scene/default.scene": "94b6c21f6ce3044d9a762504e536e06c0aefb1eb1ef761aa2101e9694ffcff4c",
    "default_prefab/3d/Cube.prefab": "fc4bce24f14b90b5f08188b05c1826b0d1d40888eadc141558b6d97ba34c0e2c",
}


def dependencies(offline: bool) -> Path:
    base = cocos_runtime.ensure(offline=offline).parent
    local_ts.prepare(base, offline=offline)
    folder = base / ("authoring-" + cocos_runtime.LOCK["engineCommit"][:12])
    for key, sha in TEMPLATES.items():
        target = build.local_path(folder, key)
        if target.is_file() and build.digest(target.read_bytes()) == sha:
            continue
        require(not offline, f"缺少或损坏的模板 · {key}")
        origin = "https://raw.githubusercontent.com/cocos/cocos-engine/" + cocos_runtime.LOCK["engineCommit"]
        raw = cocos_runtime._fetch(origin + "/editor/assets/" + key, 100_000)
        require(build.digest(raw) == sha, f"GitHub 模板内容变化 · {key}")
        target.parent.mkdir(parents=True, exist_ok=True)
        workspace.atomic(target, raw)
    return folder


def seed_scene(root: Path, templates: Path) -> None:
    scene = root / SCENE
    source = templates / "default_file_content/scene/default.scene"
    data = json.loads(source.read_bytes())
    key = workspace.read_json(root / CONFIG)["startScene"]
    data[0]["_name"] = "Main"
    data[1]["_id"] = key
    put(scene, data)
    meta(scene, "scene", "1.1.50", key)



def initialize(project: Path, name: str | None = None, sample: Path | None = None, *, offline: bool = False) -> dict:
    root = project.absolute()
    require(not root.exists() and not root.is_symlink(), f"保留已有工程 · {root}")
    templates = dependencies(offline)
    root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root.parent, prefix=".creator-init-") as temp:
        stage = Path(temp).resolve() / root.name
        seed(stage, name or root.name, sample)
        seed_scene(stage, templates)
        local_import.import_assets(stage)
        starter(stage, templates)
        local_import.import_assets(stage)
        put(stage / "settings/v2/packages/v2-local.json", dict(version=1, compiler="local-web",
            engine=VERSION, lock=cocos_runtime.LOCK_SHA, render={"bloom": 0.48, "exposure": 1.04,
            "fxaa": True, "shadows": True, "threshold": 1.0}))
        workspace.bind(stage, "cocos", "index.html")
        stage.rename(root)
    return dict(status="created", project=str(root), engine="cocos", version=VERSION,
                compiler="local-web", next="build")


def starter(root: Path, templates: Path) -> None:
    """Install a real, editable, removable cube instance and a TS component for new projects."""
    from .creator_graph import Graph, encode, read, ref, script
    dest = root / "assets/Prefabs/Item.prefab"
    key = str(uuid4())
    prefab = Graph(key)
    template = templates / "default_prefab/3d/Cube.prefab"
    cube = read(template)
    prefab.items[0]["_name"] = "Item"
    node = prefab.node(None, "示例物件")
    renderer = next(c for c in cube if c["__type__"] == "cc.MeshRenderer")
    prefab.component(node, "cc.MeshRenderer", _mesh=renderer["_mesh"], _materials=renderer["_materials"])
    prefab.validate()
    put(dest, prefab.items)
    meta(dest, "prefab", "1.1.50", key)
    meta(dest.parent, "directory", "1.2.0")
    scene = root / SCENE
    graph = Graph(read(root / CONFIG)["startScene"], read(scene))
    obj = graph.items[graph.root]
    obj["_prefab"] = graph.add("cc.PrefabInfo", root=None, asset=None, fileId=graph.identity("scene"),
                               instance=None, targetOverrides=None, nestedPrefabInstanceRoots=[])
    parent = graph.node(ref(graph.root), "关卡")
    graph.component(parent, script(root / "assets/Scripts/GameController.ts.meta"), speed=20)
    graph.instance(parent, prefab, "示例物件", (0, 0, 0))
    graph.validate()
    scene.write_bytes(encode(graph.items))

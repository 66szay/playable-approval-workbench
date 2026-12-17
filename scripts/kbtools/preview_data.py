"""只读解析Creator序列化数据；输出选型示意数据，不执行原游戏脚本。"""

import json
from pathlib import Path


class Serialized:
    def __init__(self, data):
        self.data = data if isinstance(data, list) else [data]

    def get(self, value):
        if isinstance(value, dict) and "__id__" in value:
            index = value["__id__"]
            if isinstance(index, int) and 0 <= index < len(self.data):
                return self.data[index]
            return {}
        return value

    def expand(self, value, depth=0):
        if depth > 9:
            return None
        value = self.get(value)
        if isinstance(value, dict):
            return {
                k: self.expand(v, depth + 1)
                for k, v in value.items()
                if k
                not in {
                    "node",
                    "_parent",
                    "_children",
                    "_components",
                    "_prefab",
                    "__prefab",
                    "_particleSystem",
                }
            }
        if isinstance(value, list):
            return [self.expand(v, depth + 1) for v in value]
        return value


def parse_clip(data, texture):
    s = Serialized(data)
    clip = next((x for x in s.data if x.get("__type__") == "cc.AnimationClip"), {})
    tracks, warnings = [], []
    for ref in clip.get("_tracks", []):
        track = s.get(ref)
        binding = s.get(track.get("_binding", {}))
        paths = s.get(binding.get("path", {})).get("_paths", [])
        prop = next((x for x in reversed(paths) if isinstance(x, str)), "")
        nodes = [
            s.get(x).get("path", "")
            for x in paths
            if isinstance(x, dict) and "Hierarchy" in s.get(x).get("__type__", "")
        ]
        channels = track.get("_channels", [track.get("_channel", {})])
        curves = [s.expand(s.get(ch).get("_curve", {})) for ch in channels]
        row = {
            "target": "/".join(nodes) or "根节点",
            "property": prop,
            "type": track.get("__type__"),
            "channels": curves,
        }
        if prop == "spriteFrame":
            row["frames"] = [
                texture(x.get("__uuid__", "")) if isinstance(x, dict) else None
                for x in curves[0].get("_values", [])
            ]
            if any(x is None for x in row["frames"]):
                warnings.append("部分序列帧纹理未解析，缺帧位置保留为空。")
        if prop not in {
            "position",
            "scale",
            "eulerAngles",
            "rotation",
            "opacity",
            "spriteFrame",
            "contentSize",
            "color",
        }:
            warnings.append("未渲染属性：" + prop)
        tracks.append(row)
    if clip.get("_events"):
        warnings.append("动画事件仅记录，预览不执行脚本回调。")
    if any(
        any(
            v.get("tangentWeightMode", 0) or v.get("easingMethod", 0)
            for v in c.get("_values", [])
            if isinstance(v, dict)
        )
        for t in tracks
        for c in t["channels"]
    ):
        warnings.append("加权切线与特殊缓动按未加权插值近似，须在引擎复验。")
    if any(t["property"] == "rotation" for t in tracks):
        warnings.append("四元数旋转以离散关键帧的平面角度示意。")
    warnings.append("节点使用独立示意对象；不还原场景层级、布局、遮罩及自定义组件。")
    return {
        "kind": "clip",
        "duration": clip.get("_duration", 0),
        "speed": clip.get("speed", 1),
        "wrap_mode": clip.get("wrapMode", 0),
        "tracks": tracks,
        "warnings": warnings,
        "fidelity": "原始曲线 / 帧序列预览 · 需在 Cocos 复验",
    }


def range_max(value, fallback=0):
    if not isinstance(value, dict):
        return fallback
    for key in ("constantMax", "constant"):
        if isinstance(value.get(key), (int, float)):
            return value[key]
    return value.get("multiplier", fallback)


def parse_particles(data, texture):
    s = Serialized(data)
    emitters, warnings = [], []
    max_end = 0
    for item in s.data:
        if item.get("__type__") != "cc.ParticleSystem" or item.get("_enabled") is False:
            continue
        node = s.get(item.get("node", {}))
        parent, active, visited = node, True, set()
        while isinstance(parent, dict) and parent and id(parent) not in visited:
            visited.add(id(parent))
            if parent.get("_active") is False:
                active = False
            parent = s.get(parent.get("_parent", {}))
        if not active:
            continue
        renderer = s.get(item.get("renderer")) or {}
        tex = texture((renderer.get("_mainTexture") or {}).get("__uuid__", ""))
        if not tex:
            warnings.append("发射器 " + node.get("_name", "未命名") + " 缺少已解析纹理，未伪造替代贴图。")
            continue
        emitter = s.expand(item)
        emitter["texture"] = tex
        emitter["name"] = node.get("_name", "粒子")
        emitter["position"] = node.get("_lpos", {"x": 0, "y": 0})
        emitter["scale"] = node.get("_lscale", {"x": 1, "y": 1})
        emitters.append(emitter)
        end = (
            max(0, emitter.get("duration", 5))
            + range_max(emitter.get("startDelay"))
            + range_max(emitter.get("startLifetime"), 1)
        )
        max_end = max(max_end, end / max(0.01, emitter.get("simulationSpeed", 1)))
    warnings.append(
        "二维参数示意：原纹理、发射量、生命周期及运动参数；发射形状采用径向投影，发射率采样起点，颜色/重力简化。未还原3D层级、碰撞、拖尾、噪声、自定义材质和Shader。"
    )
    if not emitters:
        return {
            "kind": "unavailable",
            "reason": "该预制体没有可独立预览的启用粒子及纹理；请在原工程查看。",
            "warnings": warnings,
        }
    return {
        "kind": "particle",
        "duration": min(max(max_end, 0.1), 60),
        "speed": 1,
        "emitters": emitters,
        "warnings": warnings,
        "fidelity": "原始粒子参数 + 贴图示意 · 需在 Cocos 复验",
    }


def parse_preview(kind, path, doc, library):
    # 只在当前模块的静态依赖闭包中寻找UUID，避免混入其他来源的同名图片。
    def texture(uuid):
        if not uuid:
            return None
        base = uuid.split("@")[0]
        f = next(
            (
                f
                for f in doc["files"]
                if f.get("uuid", "").split("@")[0] == base
                and f.get("preview_kind") == "image"
                and f.get("exists")
            ),
            None,
        )
        if not f:
            return None
        result = {"url": f["url"], "path": f["path"]}
        meta = next((m for m in doc["files"] if m["path"] == f["path"] + ".meta"), None)
        if meta and meta["exists"]:
            info = json.loads(library.asset(meta["asset_path"]).read_text("utf-8-sig"))
            subs = info.get("subMetas", {})
            sub = subs.get(uuid.split("@")[-1], {})
            if not sub:
                sub = next((x for x in subs.values() if x.get("importer") == "sprite-frame"), {})
            user = sub.get("userData", {})
            if user.get("width") and user.get("height"):
                result["crop"] = {
                    k: user.get(k, 0)
                    for k in ("trimX", "trimY", "width", "height", "rawWidth", "rawHeight", "rotated")
                }
        return result

    data = json.loads(Path(path).read_text("utf-8-sig"))
    return parse_clip(data, texture) if kind == "clip" else parse_particles(data, texture)

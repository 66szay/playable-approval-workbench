"""Lower a small, explicit Creator Effect subset to WebGL 2. The editor sources stay untouched."""
from __future__ import annotations

import json
import math
from pathlib import Path
import re

from . import build, cocos, workspace
from .workspace import require

# No runtime access to editor chunks. The host handles filmic output after the HDR pass.
CHUNKS = {
    "builtin/uniforms/cc-global": """
uniform mat4 cc_matViewProj;
uniform vec4 cc_mainLitDir;
uniform vec4 cc_cameraPos;
uniform vec4 cc_time;
""",
    "builtin/uniforms/cc-local": """
layout(location=4) in mat4 cc_matWorld;
#define cc_matWorldIT transpose(inverse(cc_matWorld))
""",
    "legacy/output-standard": "vec4 CCFragOutput(vec4 c) { return c; }\n",
}
ATTRIBUTES = {"a_position": 0, "a_normal": 1, "a_texCoord": 2, "a_color": 3}
IDENTIFIER = r"[A-Za-z_][A-Za-z0-9_]*"
NUMBER = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?"


def _finite(v) -> bool:
    return type(v) in (int, float) and math.isfinite(v) and abs(v) <= 3.4028235e38


def _props(header: str, label: str) -> dict:
    """Read the Creator single-line flow maps with value, optional target and editor metadata."""
    result: dict = {}
    for line in header.splitlines():
        m = re.fullmatch(rf"\s*({IDENTIFIER})\s*:\s*\{{(.*)\}}\s*", line)
        if not m or m[1] in ("rasterizerState", "blendState", "depthStencilState"):
            continue
        key, raw = m.groups()
        value = re.search(rf"\bvalue\s*:\s*(\[[^\]]+\]|{NUMBER})(?=\s*(?:,|$))", raw)
        require(value and key not in result and key not in {"constructor", "prototype", "__proto__"},
                f"无法解析材质属性或名称重复 · {label} · {key}")
        assert value
        default = json.loads(value[1]) if value[1].startswith("[") else float(value[1])
        target = re.search(rf"\btarget\s*:\s*({IDENTIFIER}(?:\.[xyzw])?)(?=\s*(?:,|$))", raw)
        require("target:" not in raw.replace(" ", "") or target, f"无效的 uniform 引用 · {label} · {key}")
        color = bool(re.search(r"\btype\s*:\s*color\b", raw))
        if color:
            require(isinstance(default, list) and len(default) == 4 and all(_finite(v) and 0 <= v <= 1 for v in default),
                    f"颜色默认值需要四个 0..1 数值 · {label} · {key}")
            assert isinstance(default, list)
            default = [round(v * 255) for v in default]
        result[key] = dict(default=default, target=target[1] if target else key, color=color,
                           linear=bool(re.search(r"\blinear\s*:\s*true\b", raw)))
    return result


def _lower(source: str, entry: str, vertex: bool, uniforms: dict, label: str) -> str:
    def include(m: re.Match[str]) -> str:
        chunk = m[1]
        require(chunk in CHUNKS and (vertex or chunk != "builtin/uniforms/cc-local"),
                f"本地渲染器不支持此引擎片段 · {label} · {chunk}")
        return CHUNKS[chunk]

    def attribute(m: re.Match[str]) -> str:
        key = m[2]
        require(key in ATTRIBUTES, f"模型缺少受支持的 attribute · {label} · {key}")
        return f"layout(location={ATTRIBUTES[key]}) in {m[1]} {key};"

    def block(m: re.Match[str]) -> str:
        fields = []
        for field in m[1].split(";"):
            if not field.strip():
                continue
            item = re.fullmatch(rf"\s*(float|vec[234])\s+({IDENTIFIER})\s*", field)
            require(item, f"本地渲染器仅支持浮点和向量材质 uniform · {label} · {field}")
            assert item
            kind, key = item.groups()
            width = 1 if kind == "float" else int(kind[-1])
            require(uniforms.setdefault(key, width) == width, f"重复 uniform 类型不一致 · {label} · {key}")
            fields.append(f"uniform {kind} {key};")
        return "\n".join(fields)

    require(re.search(rf"\bvec4\s+{entry}\s*\(\s*(?:void\s*)?\)", source), f"找不到 vec4 入口 · {label} · {entry}")
    source = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
    source = re.sub(rf"\buniform\s+{IDENTIFIER}\s*\{{([^{{}}]*)\}}\s*;", block, source)
    if vertex:
        source = re.sub(rf"\bin\s+(vec[234])\s+({IDENTIFIER})\s*;", attribute, source)
    source = re.sub(r"(?m)^[ \t]*#include\s*<([^>\n]+)>[ \t]*$", include, source)
    require("#include" not in source and "#version" not in source, f"Effect 存在未解析的包含文件或版本声明 · {label}")
    main = f"void main(){{ gl_Position={entry}(); }}" if vertex else (
        f"layout(location=0) out vec4 localFragment;\nvoid main(){{ localFragment={entry}(); }}")
    return source + "\n" + main + "\n"


def compile_effect(text: str, label: str) -> dict:
    header = re.search(r"\bCCEffect\s*%\{(.*?)\}%", text, re.S)
    require(header, f"缺少 CCEffect · {label}")
    assert header
    body = header[1]
    require(not re.search(r"\b(?:blendState|depthStencilState|switch|embeddedMacros|propertyIndex)\s*:", body),
            f"目前仅支持单 Pass 不透明材质 · {label}")
    named = re.findall(r"\bCCProgram\s+([-\w]+)\s*%\{(.*?)\}%", text, re.S)
    programs = dict(named)
    require(len(named) == len(programs), f"CCProgram 名称重复 · {label}")
    uniforms: dict[str, int] = {}
    result: dict = {"name": label, "properties": _props(body, label), "uniforms": uniforms}
    for key, marker in (("vertex", "vert"), ("fragment", "frag")):
        matches = re.findall(rf"\b{marker}\s*:\s*([-\w]+):({IDENTIFIER})", body)
        require(len(matches) == 1 and matches[0][0] in programs, f"需要单个 {marker} 程序 · {label}")
        group, entry = matches[0]
        result[key] = _lower(programs[group], entry, key == "vertex", uniforms, label)
    for key, spec in result["properties"].items():
        name, _, axis = spec["target"].partition(".")
        require(name in uniforms and (not axis or "xyzw".index(axis) < uniforms[name]),
                f"材质属性未绑定 uniform · {label} · {key}")
        spec["width"] = 1 if axis else uniforms[name]
    return result


def _value(value, spec: dict, label: str):
    if spec["color"]:
        if isinstance(value, dict) and value.get("__type__") == "cc.Color":
            value = [value.get(k) for k in "rgba"]
        require(isinstance(value, list) and len(value) == 4 and
                all(type(n) is int and 0 <= n <= 255 for n in value), f"颜色应使用 cc.Color · {label}")
    if spec["width"] == 1:
        require(_finite(value), f"材质需要浮点数 · {label}")
    else:
        if not spec["color"] and isinstance(value, dict) and value.get("__type__") == f"cc.Vec{spec['width']}":
            value = [value.get(k) for k in "xyzw"[:spec["width"]]]
        require(isinstance(value, list) and len(value) == spec["width"] and all(_finite(n) for n in value),
                f"材质需要 {spec['width']} 维向量 · {label}")
    return value


def compile_materials(root: Path) -> dict:
    """Convert UUID-linked .mtl and .effect files without relying on a Creator import cache."""
    root = root.resolve(strict=True)
    assets = build.local_path(root, "assets")
    programs: dict = {}
    materials: dict = {}
    by_key: dict = {}
    for suffix in ("effect", "mtl"):
        for file in sorted(assets.rglob("*." + suffix)):
            relative = file.relative_to(root).as_posix()
            file = build.local_path(root, relative)
            meta = workspace.read_json(build.local_path(root, relative + ".meta"))
            uid = meta.get("uuid")
            require(isinstance(uid, str) and uid and cocos.uuid_key(uid) not in by_key, f"材质/Effect UUID 缺失或重复 · {relative}")
            assert isinstance(uid, str)
            by_key[cocos.uuid_key(uid)] = uid
            if suffix == "effect":
                programs[uid] = compile_effect(file.read_text("utf-8-sig"), file.stem)
                continue
            data = workspace.read_json(file)
            require(data.get("__type__") == "cc.Material" and data.get("_techIdx", 0) == 0,
                    f"需要 cc.Material 的首个 technique · {relative}")
            effect = data.get("_effectAsset")
            require(isinstance(effect, dict) and isinstance(effect.get("__uuid__"), str), f"材质缺少 Effect · {relative}")
            assert isinstance(effect, dict)
            key = by_key.get(cocos.uuid_key(effect["__uuid__"]))
            require(key in programs, f"本地渲染器需要工程内的 Effect · {relative}")
            program = programs[key]
            for field in ("_props", "_defines", "_states"):
                rows = data.get(field) or []
                require(isinstance(rows, list) and len(rows) <= 1 and (not rows or isinstance(rows[0], dict)),
                        f"目前仅支持单 Pass 材质 · {relative} · {field}")
            raw = (data.get("_props") or [{}])[0]
            defines = (data.get("_defines") or [{}])[0]
            require(not (data.get("_states") or [{}])[0], f"尚不支持材质状态覆盖 · {relative}")
            for macro, value in defines.items():
                require(re.fullmatch(IDENTIFIER, macro) and type(value) in (int, bool), f"不支持的宏定义 · {relative} · {macro}")
            properties = program["properties"]
            require(raw.keys() <= properties.keys(), f"未声明材质属性 · {relative} · {raw.keys() - properties.keys()}")
            props = {name: _value(raw.get(name, spec["default"]), spec, f"{relative} · {name}")
                     for name, spec in properties.items()}
            materials[uid] = dict(name=data.get("_name") or file.stem, effect=key, effectName=program["name"],
                                  props=props, defines=defines)
    return dict(programs=programs, materials=materials)

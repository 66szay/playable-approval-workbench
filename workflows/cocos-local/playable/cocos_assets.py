"""Local, self-contained assets for Cocos Web. Projects keep the original bytes."""
from __future__ import annotations

from io import BytesIO
import json
import math
import struct
import wave
import zlib

from . import build
from .workspace import require

MIME = {
    ".glb": "model/gltf-binary", ".png": "image/png", ".webp": "image/webp",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".mp3": "audio/mpeg",
    ".wav": "audio/wav", ".ogg": "audio/ogg",
}
MAX_BYTES = 8_000_000


def _image(mime: str, raw: bytes) -> None:
    """Check containers here. Actual pixel decoding belongs to the browser."""
    if mime == "image/png":
        require(raw.startswith(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") and len(raw) >= 45
                and min(struct.unpack_from(">II", raw, 16)) > 0, "PNG 文件头无效")
        pos, pixels = 8, False
        while pos + 12 <= len(raw):
            size, chunk = struct.unpack_from(">I4s", raw, pos)
            end = pos + 8 + size
            require(end + 4 <= len(raw) and zlib.crc32(raw[pos+4:end]) == struct.unpack_from(">I", raw, end)[0],
                    "PNG 数据块损坏")
            pixels |= chunk == b"IDAT" and size > 0
            pos = end + 4
            if chunk == b"IEND":
                require(not size and pixels and pos == len(raw), "PNG 缺少像素或尾部损坏")
                return
    elif mime == "image/jpeg":
        require(raw.startswith(b"\xff\xd8\xff") and raw.endswith(b"\xff\xd9"), "JPEG 头尾无效")
        pos, frame = 2, False
        while pos + 4 <= len(raw) and raw[pos] == 255:
            if raw[pos+1] == 255:
                pos += 1
                continue
            tag, size = struct.unpack_from(">BH", raw, pos + 1)
            require(size >= 2 and pos + 2 + size <= len(raw), "JPEG 数据段越界")
            if tag in (192, 193, 194):
                frame = size >= 8 and min(struct.unpack_from(">HH", raw, pos + 5)) > 0
            pos += 2 + size
            if tag == 218 and frame and pos < len(raw) - 2:
                return
    elif mime == "image/webp":
        require(raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
                and int.from_bytes(raw[4:8], "little") + 8 == len(raw), "WebP 头或长度无效")
        pos = 12
        while pos + 8 <= len(raw):
            kind, size = struct.unpack_from("<4sI", raw, pos)
            pos += 8
            require(pos + size <= len(raw), "WebP 数据段越界")
            if (kind == b"VP8 " and size > 10 and raw[pos+3:pos+6] == b"\x9d\x01\x2a"
                    or kind == b"VP8L" and size > 5 and raw[pos] == 47):
                return
            pos += size + (size % 2)
    raise ValueError(f"图片格式不支持或数据不完整 · {mime}")


def _audio(mime: str, raw: bytes) -> None:
    if mime == "audio/wav":
        with wave.open(BytesIO(raw), "rb") as wav:
            frames = wav.getnframes()
            require(frames > 0 and wav.getframerate() > 0
                    and len(wav.readframes(frames)) == frames * wav.getsampwidth() * wav.getnchannels(),
                    "WAV 音频数据不完整")
    elif mime == "audio/ogg":
        pos = 0
        while pos < len(raw):
            require(pos + 27 <= len(raw) and raw.startswith(b"OggS\0", pos), "Ogg 页头无效")
            start = pos + 27 + raw[pos+26]
            end = start + sum(raw[pos+27:start])
            require(end <= len(raw), "Ogg 数据越界")
            if pos == 0:
                require(raw.startswith((b"\x01vorbis", b"OpusHead"), start) and end < len(raw),
                        "需要 Ogg Vorbis 或 Opus 音频")
            pos = end
    else:
        pos = 0
        if raw.startswith(b"ID3"):
            require(len(raw) >= 10 and max(raw[6:10]) < 128, "MP3 ID3 标签无效")
            pos = 10 + sum(b << (7 * i) for i, b in enumerate(reversed(raw[6:10])))
        require(pos + 4 <= len(raw), "MP3 缺少音频帧")
        a, b, c = raw[pos:pos+3]
        version, bitrate, rate = (b >> 3) & 3, c >> 4, (c >> 2) & 3
        require(a == 255 and b & 0xe6 == 0xe2 and version != 1 and 0 < bitrate < 15 and rate != 3,
                "MP3 帧头无效")
        rates = ((32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320) if version == 3 else
                 (8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160))
        size = (288000 if version == 0 else 144000) * rates[bitrate-1] // (44100, 48000, 32000)[rate]
        require(pos + size + ((c >> 1) & 1) <= len(raw), "MP3 帧被截断")


def _index(items: list, key: int, label: str):
    require(type(key) is int and 0 <= key < len(items), f"GLB {label} 索引越界 · {key}")
    return items[key]


def _vector(values: list, size: int, name: str) -> None:
    require(isinstance(values, list) and len(values) == size
            and all(type(x) in (int, float) and abs(x) <= 3.4028235e38 for x in values),
            f"GLB {name} 应有 {size} 个有效数值")


def _hierarchy(doc: dict) -> None:
    nodes = doc["nodes"]
    parents: set[int] = set()
    for node in nodes:
        require(isinstance(node.get("name", ""), str), "GLB 节点名无效")
        require("skin" not in node and "weights" not in node, "不支持 GLB 骨骼或形变")
        if "mesh" in node:
            _index(doc["meshes"], node["mesh"], "mesh")
        require("matrix" not in node or not (node.keys() & {"translation", "rotation", "scale"}),
                "GLB 节点不能混合 matrix 和 TRS")
        for name, width in (("translation", 3), ("rotation", 4), ("scale", 3), ("matrix", 16)):
            if name in node:
                _vector(node[name], width, name)
        if "rotation" in node:
            require(abs(sum(v*v for v in node["rotation"]) - 1) < .001, "GLB 四元数未归一化")
        require(isinstance(node.get("children", []), list), "GLB children 必须是数组")
        for child in node.get("children", []):
            _index(nodes, child, "children")
            require(child not in parents, "GLB 节点存在多个父引用")
            parents.add(child)
    roots = [i for i in range(len(nodes)) if i not in parents]
    selected = roots
    if doc["scenes"] or "scene" in doc:
        for scene in doc["scenes"]:
            group = scene.get("nodes", [])
            require(isinstance(group, list) and len(group) == len(set(group)), "GLB 场景节点重复或无效")
            for i in group:
                _index(nodes, i, "scene.nodes")
                require(i not in parents, "GLB 场景引用非根节点")
        selected = _index(doc["scenes"], doc.get("scene", 0), "scene").get("nodes", [])
    # Iterative traversal catches cycles even in an unselected part of the graph.
    selected_set = set(selected)
    queue = [(i, i in selected_set) for i in roots]
    visible_mesh = False
    for i, visible in queue:
        visible_mesh |= visible and "mesh" in nodes[i]
        queue.extend((child, visible) for child in nodes[i].get("children", []))
    require(len(queue) == len(nodes), "GLB 节点存在循环引用")
    require(visible_mesh, "GLB 默认场景未引用网格")


def _materials(doc: dict, binary: bytes) -> None:
    for sampler in doc["samplers"]:
        require(sampler.get("magFilter", 9729) in (9728, 9729)
                and sampler.get("minFilter", 9987) in (9728, 9729, 9984, 9985, 9986, 9987)
                and all(sampler.get(field, 10497) in (33071, 33648, 10497) for field in ("wrapS", "wrapT")),
                "GLB sampler 参数无效")
    for image in doc["images"]:
        require("uri" not in image, "不支持 GLB 外部引用或 data URI，请内嵌贴图")
        view = _index(doc["bufferViews"], image["bufferView"], "image.bufferView")
        start = view.get("byteOffset", 0)
        _image(image["mimeType"], binary[start:start+view["byteLength"]])
    for tex in doc["textures"]:
        if "sampler" in tex:
            _index(doc["samplers"], tex["sampler"], "sampler")
        ext = tex.get("extensions", {})
        if "EXT_texture_webp" in ext:
            source = _index(doc["images"], ext["EXT_texture_webp"]["source"], "WebP source")
            require(source["mimeType"] == "image/webp", "GLB WebP 贴图格式不符")
        if "source" in tex or "EXT_texture_webp" not in ext:
            _index(doc["images"], tex["source"], "texture.source")
    for material in doc["materials"]:
        require(material.get("alphaMode", "OPAQUE") in ("OPAQUE", "MASK", "BLEND"), "GLB alphaMode 无效")
        if "alphaCutoff" in material:
            _vector([material["alphaCutoff"]], 1, "alphaCutoff")
        pbr = material.get("pbrMetallicRoughness", {})
        for block, field, width in ((material, "emissiveFactor", 3), (pbr, "baseColorFactor", 4),
                                    (pbr, "roughnessFactor", 1), (pbr, "metallicFactor", 1)):
            if field in block:
                values = [block[field]] if width == 1 else block[field]
                _vector(values, width, field)
                require(min(values) >= 0 and max(values) <= 1, f"GLB {field} 超出 0–1 范围")
        for block in (pbr, material):
            for name, ref in block.items():
                if name.endswith("Texture"):
                    _index(doc["textures"], ref["index"], name)
                    if name == "baseColorTexture":
                        require(ref.get("texCoord", 0) == 0, "GLB 基色仅支持 TEXCOORD_0")


def _meshes(doc: dict, binary: bytes) -> int:
    accessors, views = doc["accessors"], doc["bufferViews"]
    formats = {5121: "B", 5123: "H", 5125: "I", 5126: "f"}
    checked: set[int] = set()
    maxima: dict[int, int] = {}

    def attribute(key: int, name: str) -> int:
        accessor = _index(accessors, key, "accessor")
        view = _index(views, accessor["bufferView"], "accessor.bufferView")
        count, component, kind = accessor["count"], accessor["componentType"], accessor["type"]
        normalized = accessor.get("normalized", False)
        require(type(count) is int and count > 0 and type(normalized) is bool and type(component) is int,
                f"GLB {name} accessor 格式无效")
        if name == "indices":
            require(kind == "SCALAR" and component in (5121, 5123, 5125)
                    and not normalized and "byteStride" not in view, "GLB 三角形索引格式无效")
        elif name.startswith(("COLOR_", "TEXCOORD_")):
            require((kind in ("VEC3", "VEC4") if name.startswith("COLOR_") else kind == "VEC2")
                    and (component == 5126 and not normalized or component in (5121, 5123) and normalized),
                    f"GLB {name} 要求 float 或归一化的 u8/u16")
        else:
            require(name in ("POSITION", "NORMAL", "TANGENT") and component == 5126 and not normalized
                    and kind == ("VEC4" if name == "TANGENT" else "VEC3"), f"不支持 GLB 属性或数据类型 · {name}")
        if key in checked:
            return count
        checked.add(key)
        width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[kind]
        value = struct.Struct("<" + formats[component] * width)
        offset = accessor.get("byteOffset", 0)
        stride = view.get("byteStride", value.size)
        start = view.get("byteOffset", 0) + offset
        require(type(offset) is int and offset >= 0 and offset % (value.size // width) == 0
                and start % (value.size // width) == 0
                and stride >= value.size and offset + (count-1)*stride + value.size <= view["byteLength"],
                f"GLB {name} accessor 数据越界或未对齐")
        for field in ("min", "max"):
            if field in accessor:
                _vector(accessor[field], width, field)
        if "min" in accessor and "max" in accessor:
            require(all(accessor["min"][i] <= accessor["max"][i] for i in range(width)), "GLB 边界范围无效")
        if name == "indices":
            maxima[key] = max(value.iter_unpack(memoryview(binary)[start:start + count*stride]))[0]
            require(maxima[key] != (1 << (8*value.size)) - 1, "GLB 索引使用了 WebGL 保留的图元重启值")
        elif component == 5126:
            require(all(math.isfinite(x) for i in range(count) for x in value.unpack_from(binary, start + i*stride)),
                    f"GLB {name} 存在非有限值")
        return count

    triangles = 0
    for mesh in doc["meshes"]:
        require(isinstance(mesh["primitives"], list) and mesh["primitives"] and "weights" not in mesh,
                "GLB 网格没有图元或包含形变")
        for prim in mesh["primitives"]:
            require("KHR_draco_mesh_compression" not in prim.get("extensions", {}), "请先解码 GLB Draco")
            require(prim.get("mode", 4) == 4 and "targets" not in prim, "仅支持 GLB 静态三角网格")
            attrs = prim["attributes"]
            count = attribute(attrs["POSITION"], "POSITION")
            for name, key in attrs.items():
                require(not name.startswith(("JOINTS_", "WEIGHTS_")), "不支持 GLB 骨骼")
                require(name != "indices" and attribute(key, name) == count, "GLB 顶点属性数量不一致")
            if "material" in prim:
                mat = _index(doc["materials"], prim["material"], "material")
                if "baseColorTexture" in mat.get("pbrMetallicRoughness", {}):
                    require("TEXCOORD_0" in attrs, "GLB 基色贴图缺少 TEXCOORD_0")
            if "indices" in prim:
                key = prim["indices"]
                size = attribute(key, "indices")
                require(maxima[key] < count, "GLB 三角面索引超出顶点范围")
            else:
                size = count
            require(size % 3 == 0, "GLB 三角网格的顶点或索引数必须是 3 的倍数")
            triangles += size // 3
    return triangles


def _invalid_json_number(token: str):
    raise ValueError(f"GLB JSON 数值无效 · {token}")


def _glb(raw: bytes) -> dict:
    magic, version, size, length, tag = struct.unpack_from("<4sIII4s", raw)
    end = 20 + length
    require(magic == b"glTF" and version == 2 and size == len(raw) and tag == b"JSON"
            and length % 4 == 0 and end+8 <= size, "需要完整的 GLB 2.0")
    count, tag = struct.unpack_from("<I4s", raw, end)
    require(tag == b"BIN\0" and count % 4 == 0 and end+8+count == size, "GLB 缺少有效内嵌 BIN")
    doc = json.loads(raw[20:end].decode("utf8"), object_pairs_hook=build.unique_fields,
                     parse_constant=_invalid_json_number)
    require(doc["asset"]["version"] == "2.0", "需要 GLB 2.0")
    for name in ("buffers", "bufferViews", "accessors", "nodes", "meshes", "scenes", "materials",
                 "images", "textures", "samplers"):
        entries = doc.setdefault(name, [])
        require(isinstance(entries, list) and all(isinstance(v, dict) for v in entries), f"GLB {name} 格式错误")
    require(not doc.get("skins") and not doc.get("animations"), "不支持 GLB 骨骼或动画，请导出静态模型")
    extensions = set(doc.get("extensionsUsed", [])) | set(doc.get("extensionsRequired", []))
    require(not extensions.intersection({"KHR_draco_mesh_compression", "EXT_meshopt_compression",
                                         "KHR_meshopt_compression"}), "请先解码 GLB Draco 或 meshopt 压缩")
    unsupported = set(doc.get("extensionsRequired", [])) - {"EXT_texture_webp", "KHR_materials_unlit"}
    require(not unsupported, f"GLB 含不支持的必需扩展 · {unsupported}")
    require(len(doc["buffers"]) == 1 and "uri" not in doc["buffers"][0], "不支持 GLB 外部引用")
    size = doc["buffers"][0]["byteLength"]
    require(type(size) is int and 0 < size <= count < size+4, "GLB BIN 长度不符")
    for view in doc["bufferViews"]:
        require(not any("meshopt" in name for name in view.get("extensions", {})), "请先解码 meshopt")
        start, length = view.get("byteOffset", 0), view["byteLength"]
        require(view.get("buffer", 0) == 0 and type(start) is int and type(length) is int
                and start >= 0 and length > 0 and start+length <= size, "GLB bufferView 数据越界")
        if "byteStride" in view:
            stride = view["byteStride"]
            require(type(stride) is int and 4 <= stride <= 252 and stride % 4 == 0, "GLB byteStride 无效")
    for accessor in doc["accessors"]:
        require("sparse" not in accessor, "不支持 GLB sparse accessor")
        _index(doc["bufferViews"], accessor["bufferView"], "bufferView")
    binary = raw[end+8:]
    _hierarchy(doc)
    _materials(doc, binary)
    triangles = _meshes(doc, binary)
    return dict(meshes=len(doc["meshes"]), nodes=len(doc["nodes"]), triangles=triangles, images=len(doc["images"]))


def validate_asset(suffix: str, raw: bytes) -> dict:
    """Return stable manifest fields. Never parse source filenames as code or URLs."""
    suffix = suffix.lower()
    require(suffix in MIME, f"不支持的素材后缀 · {suffix}")
    require(0 < len(raw) <= MAX_BYTES, f"素材为空或超过 {MAX_BYTES} 字节")
    mime = MIME[suffix]
    info = dict(sha256=build.digest(raw), bytes=len(raw), mime=mime)
    try:
        if suffix == ".glb":
            info.update(_glb(raw))
        elif mime.startswith("image/"):
            _image(mime, raw)
        else:
            _audio(mime, raw)
    # wave raises RuntimeError for a truncated chunk whose seek would leave the RIFF container.
    except (AttributeError, KeyError, IndexError, OverflowError, TypeError, RuntimeError,
            EOFError, struct.error, wave.Error) as exc:
        raise ValueError(f"素材结构无效 · {suffix} · {exc}") from exc
    return info

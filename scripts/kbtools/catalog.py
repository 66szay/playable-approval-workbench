"""Resource classification and Cocos layout extraction. No game scripts are run."""

from __future__ import annotations
from collections import defaultdict
import json
from pathlib import PurePosixPath
import re

from .pack import distinct, key, metadata
from .preview_data import parse_clip, parse_particles

IMAGES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp"}
MODELS = {".glb", ".gltf", ".fbx", ".obj"}
MEDIA = {".wav", ".mp3", ".ogg", ".m4a", ".aac", ".opus", ".flac"}
VIDEO = {".mp4", ".webm", ".mov", ".m4v"}
GUIDE = re.compile(
    r"guide|tutorial|finger|joystick|hand(?:[._-]|$)|pointer|引导|手势|手指|指引|提示点击", re.I
)
HUD = re.compile(r"\bhud|TopUI|top[-_ ]?(bar|panel)|金币栏|体力栏|顶部|倒计时|进度栏|头像", re.I)
RESULT = re.compile(
    r"settle(?:ment)?[._/-]|settlement|victory|defeat|game[_-]?(win|fail|over|result)|end[-_ ]?card|奖励|胜利|失败|结算|shibai|hdjl",
    re.I,
)
EFFECT = re.compile(r"cocos_effect|(?:^|/)(?:fx|vfx|effect|effects)[/_]|特效|粒子", re.I)
SDK = re.compile(r"(?:^|/)(?:sdk|playcools|mraid|ad[s_-]?(?:api|sdk))", re.I)
NAMES = {
    "model": "模型",
    "image": "2D 图片",
    "spine": "Spine",
    "guide": "引导 UI",
    "hud": "HUD",
    "settlement": "结算界面",
    "ui": "组合 UI",
    "module": "模块",
    "script": "脚本",
    "effect": "特效",
    "motion": "动画",
    "scene": "场景",
    "card": "知识卡",
    "workflow": "工作流",
    "case": "玩法经验",
    "file": "其他文件",
    "sdk": "SDK",
    "video": "视频",
    "audio": "音频",
    "doc": "文档",
}


def classify(path):
    ext = PurePosixPath(path).suffix.lower()
    if ext in MODELS:
        return "model"
    if ext in IMAGES:
        return "image"
    if ext in MEDIA:
        return "audio"
    if ext in VIDEO:
        return "video"
    if ext in {".effect", ".glsl", ".vert", ".frag", ".mtl", ".shader", ".particle", ".plist"}:
        return "effect"
    if ext in {".anim", ".clip"}:
        return "motion"
    if ext in {".scene", ".prefab"}:
        return "effect" if ext == ".prefab" and EFFECT.search(path) else "scene"
    if ext in {".js", ".mjs", ".ts", ".tsx", ".cs", ".cjs", ".py", ".html", ".htm", ".lua", ".css"}:
        return "sdk" if SDK.search(path) else "script"
    if ext in {".md", ".txt", ".rst", ".csv", ".yaml", ".yml"}:
        return "doc"
    return "file"


def group_kind(path):
    if GUIDE.search(path):
        return "guide"
    if HUD.search(path):
        return "hud"
    if RESULT.search(path):
        return "settlement"
    return None


def short_title(text, fallback):
    title = re.search(r"^#\s+(.+)$", text, re.M)
    return title.group(1).strip()[:130] if title else fallback


def body(builder, fid):
    stored = builder.blobs.get(builder.files[fid].get("sha256"))
    return stored if isinstance(stored, bytes) else stored.read_bytes() if stored else b""


def read_data(builder, fid):
    row = builder.files[fid]
    if row.get("missing") or row.get("size", 0) > 20 * 1024 * 1024:
        return None
    try:
        return json.loads(body(builder, fid).decode("utf-8-sig"))
    except (ValueError, UnicodeError, RecursionError):
        return None


def atlas_pages(text):
    names = []
    for block in re.split(r"\r?\n\s*\r?\n", text.strip()):
        head = block.strip().splitlines()
        if not head:
            continue
        name = head[0].strip()
        if name and ":" not in name and not name.startswith(("/", "\\")) and ".." not in name.split("/"):
            names.append(name)
    return names


def spine_details(builder, fid, index, record=None):
    f = builder.files[fid]
    if not f["path"].lower().endswith((".json", ".skel")):
        return
    raw = read_data(builder, fid) if f["path"].lower().endswith(".json") else None
    if not record and f["path"].lower().endswith(".skel"):
        match = re.search(rb"\b(3\.8\.\d+|4\.2\.\d+)", body(builder, fid)[:128])
        if not match:
            return {"type": "unavailable", "source": "spine", "reason": "未识别到支持的二进制骨骼版本"}, []
        record = dict(format="binary", export_version=match[1].decode())
    if not record:
        if not isinstance(raw, dict) or "bones" not in raw or "animations" not in raw:
            return
        header = raw.get("skeleton", {})
        record = dict(export_version=header.get("spine", "") if isinstance(header, dict) else "")
    version = re.match(r"^(\d+\.\d+)", record.get("export_version") or "")
    if raw and not isinstance(raw, dict):
        return
    root = PurePosixPath(f["path"])
    atlas = record.get("atlas") or str(root.with_suffix(".atlas"))
    lookup = lambda path: index.get((f["project"], path.casefold()))
    aid = lookup(atlas) or lookup(atlas + ".txt")
    preview = dict(
        type="spine",
        version=version[1] if version else "",
        exportVersion=record.get("export_version", ""),
        format=record.get("format", "json"),
        actions=record.get("animations") or list((raw or {}).get("animations", {})),
        skins=record.get("skins")
        or [s.get("name", "") if isinstance(s, dict) else str(s) for s in (raw or {}).get("skins", [])],
    )
    if not aid or builder.files[aid].get("missing"):
        return {"type": "unavailable", "reason": "缺少同目录图集", "source": "spine"}, []
    pages = record.get("pages") or atlas_pages(body(builder, aid).decode("utf-8-sig", errors="replace"))
    page_refs = []
    for p in pages:
        image = lookup(str(PurePosixPath(atlas).parent / p))
        if (
            not image
            and len(pages) == 1
            and ".media/" in f["path"]
            and root.stem.casefold().endswith(PurePosixPath(p).stem.casefold())
        ):
            image = lookup(str(root.with_suffix(PurePosixPath(p).suffix)))
        if not image or builder.files[image].get("missing"):
            return {"type": "unavailable", "reason": "缺少纹理页 " + p, "source": "spine"}, [aid]
        page_refs.append(dict(name=p, file=image))
    if not pages:
        return {"type": "unavailable", "source": "spine", "reason": "未识别到图集页"}, [aid]
    preview.update(atlas=aid, pages=page_refs)
    return preview, [aid, *[p["file"] for p in page_refs]]


def param_preview(builder, fid, kind, uuid, index):
    raw = read_data(builder, fid)
    if not raw:
        return None, []
    project = builder.files[fid]["project"]
    related = []

    def texture(value):
        image = uuid.get((project, value.split("@")[0]))
        if (
            not image
            or builder.files[image].get("missing")
            or classify(builder.files[image]["path"]) != "image"
        ):
            return None
        related.append(image)
        out = {"file": image}
        meta = index.get((project, (builder.files[image]["path"] + ".meta").casefold()))
        info = read_data(builder, meta) if meta else None
        if info:
            subs = info.get("subMetas", {})
            sub = subs.get(value.split("@")[-1]) or next(
                (v for v in subs.values() if v.get("importer") == "sprite-frame"), {}
            )
            user = sub.get("userData") or {}
            if user.get("width") and user.get("height"):
                out["crop"] = {
                    k: user.get(k, 0)
                    for k in ["trimX", "trimY", "width", "height", "rawWidth", "rawHeight", "rotated"]
                }
        return out

    try:
        result = (parse_clip if kind == "motion" else parse_particles)(raw, texture)
        result["type"] = result.pop("kind")
        if result.get("tracks") and all(
            t.get("property") == "spriteFrame" and not any(t.get("frames", [])) for t in result["tracks"]
        ):
            result.update(type="unavailable", reason="原库缺少序列帧纹理，文件与依赖中可查看动画源数据。")
        if len(json.dumps(result)) > 1024 * 1024:
            raise ValueError("轨道过大")
        return result, related
    except (ValueError, AttributeError, KeyError, TypeError, IndexError, RecursionError):
        return dict(type="unavailable", reason="无法解析当前版本序列化数据，请在源引擎核对"), []


def link_assets(b, *, spine=None, categories=None, edges=None, previews=True):
    """Keep project boundaries, even where another project has identical IDs or bytes."""
    index = {(f["project"], f["path"].casefold()): f["id"] for f in b.files.values()}
    uuid = {}
    for f in b.files.values():
        if f.get("uuid") and not f["path"].endswith(".meta"):
            uuid.setdefault((f["project"], f["uuid"].split("@")[0]), f["id"])
    metas = defaultdict(list)
    search_budget = 3000000
    for fid, f in b.files.items():
        if not f["path"].lower().endswith(".meta"):
            continue
        target = index.get((f["project"], f["path"][:-5].casefold()))
        if not target:
            continue
        metas[target].append(fid)
        if not b.files[target].get("uuid") and not f.get("missing"):
            data = read_data(b, fid)
            if isinstance(data, dict) and data.get("uuid"):
                uuid[(f["project"], data["uuid"])] = target
                b.files[target]["uuid"] = data["uuid"]
    for fid, f in b.files.items():
        if f["path"].endswith(".meta"):
            continue
        pid = f["project"]
        tags = list(f.get("tags", []))
        types = (categories or {}).get(fid, set())
        kind = classify(f["path"])
        p = PurePosixPath(f["path"])
        title = f.get("label") or p.name
        desc = f.get("note", "")
        if "sdk" in types and kind == "script":
            kind = "sdk"
        if "effects" in types and p.suffix == ".prefab":
            kind = "effect"
        if "effects" in types:
            tags.append("特效")
        if "motion" in types:
            tags.append("动效")
        for tag in (
            "hud",
            "system-ui",
            "buttons-icons",
            "background",
            "gameplay",
            "current-hud",
            "current-settlement",
        ):
            if tag in types:
                tags.append(tag)
        extra = group_kind(f["path"])
        if extra:
            tags.append(NAMES[extra])
        preview = None
        search = None
        related = []
        if not f.get("missing"):
            if p.suffix.lower() == ".prefab" and kind == "scene" and b'cc.ParticleSystem"' in body(b, fid):
                kind = "effect"
            sp = (
                spine_details(b, fid, index, (spine or {}).get(fid))
                if previews and p.suffix.lower() in {".json", ".skel"}
                else None
            )
            if sp:
                kind = "spine"
                preview, related = sp
                tags.extend(
                    [
                        preview.get("exportVersion", ""),
                        *preview.get("actions", []),
                        *preview.get("skins", []),
                    ]
                )
            elif previews and (kind == "motion" or (p.suffix.lower() == ".prefab" and kind == "effect")):
                preview, related = param_preview(b, fid, kind, uuid, index)
            if p.suffix.lower() == ".md":
                raw = body(b, fid).decode("utf-8-sig", errors="replace")
                title = short_title(raw, title)
                search = raw[: min(search_budget, 24000)]
                search_budget -= len(search)
                matches = re.search(r"^tags:\s*\[([^\]]*)\]", raw, re.M)
                if matches:
                    tags.extend(v.strip() for v in matches[1].split(","))
                if not desc:
                    text = re.sub(r"^---.*?---", "", raw, flags=re.S)
                    desc = " ".join(line for line in text.splitlines() if not line.startswith(("#", "|")))[
                        :360
                    ]
        # Preserve actual UUID and module dependencies, without traversing into
        # another project's files. Cyclic scene graphs are normal.
        deps = distinct([*related, *(edges or {}).get(fid, []), *metas.get(fid, [])])
        for uid in f.pop("deps", []):
            found = uuid.get((pid, str(uid).split("@")[0]))
            if found and found != fid:
                deps.append(found)
        deps = distinct(
            v for k in deps if k in b.files and b.files[k]["project"] == pid for v in [k, *metas.get(k, [])]
        )
        if deps:
            f["links"] = deps
        thumb = next((k for k in related if classify(b.files[k]["path"]) == "image"), None)
        if f.get("section"):
            kind = f["section"]
        b.entry(
            "a-" + fid,
            pid,
            kind,
            title,
            file=fid,
            files=[*related, *metas.get(fid, [])],
            tags=distinct(tags)[:90],
            state=f.get("state", "candidate"),
            summary=desc,
            search=search,
            preview=preview,
            thumb=thumb,
            priority=f.get("priority", 0),
        )
    return index, uuid


def scene_layout(b, scene_fid, uuid):
    """Translate source UITransform, parent transforms and asset references to a static layout."""
    doc = read_data(b, scene_fid)
    if not isinstance(doc, list) or len(doc) > 100000:
        return {}

    def resolve(x):
        idx = x.get("__id__") if isinstance(x, dict) else None
        return (
            doc[idx] if isinstance(idx, int) and 0 <= idx < len(doc) and isinstance(doc[idx], dict) else {}
        )

    pid = b.files[scene_fid]["project"]

    def layer(node, depth, parent, trail):
        if depth > 60 or id(node) in seen:
            return []
        seen.add(id(node))
        name = node.get("_name") or ""
        path = "/".join([*trail, name])
        pos = node.get("_lpos") or {}
        scale = node.get("_lscale") or {}
        x, y, sx, sy = parent
        x += pos.get("x", 0) * sx
        y -= pos.get("y", 0) * sy
        sx *= scale.get("x", 1)
        sy *= scale.get("y", 1)
        parts = [resolve(c) for c in node.get("_components", [])]
        transform = next((c for c in parts if c.get("__type__") == "cc.UITransform"), {})
        size = transform.get("_contentSize", {})
        anchor = transform.get("_anchorPoint", {})
        w = abs(sx * size.get("width", 0))
        h = abs(sy * size.get("height", 0))
        out = []
        for comp in parts:
            kind = comp.get("__type__")
            if (
                kind not in ("cc.Sprite", "sp.Skeleton", "cc.Label")
                or comp.get("_enabled") is False
                or not w
                or not h
            ):
                continue
            color = comp.get("_color") or {}
            ref = (comp.get("_spriteFrame") or comp.get("_skeletonData") or {}).get("__uuid__", "")
            fid = uuid.get((pid, ref.split("@")[0])) if ref else None
            if kind != "cc.Label" and not fid:
                continue
            if fid and b.files[fid].get("missing"):
                continue
            if kind == "sp.Skeleton" and b.entries.get("a-" + fid, {}).get("kind") != "spine":
                continue
            item = metadata(
                name=name,
                source=path,
                file=fid,
                opacity=round(color.get("a", 255) / 255, 3),
                x=round(x - w * anchor.get("x", 0.5), 2),
                y=round(y - h * (1 - anchor.get("y", 0.5)), 2),
                w=round(w, 2),
                h=round(h, 2),
                angle=-(node.get("_euler") or {}).get("z", 0),
            )
            if kind == "cc.Label":
                item.update(
                    text=str(comp.get("_string", ""))[:100],
                    font=round(abs(sx * comp.get("_fontSize", 24)), 1),
                    color="#" + "".join("%02x" % int(color.get(k, 255)) for k in "rgb"),
                )
            if kind == "sp.Skeleton":
                item["skeleton"] = "a-" + fid
            if kind == "cc.Sprite" and name.lower() == "gq":
                item["spin"] = 4
            out.append(item)
        for ref in node.get("_children", []):
            child = resolve(ref)
            if child.get("_active") is not False:
                out.extend(layer(child, depth + 1, (x, y, sx, sy), [*trail, name]))
        return out

    layouts = {}
    for node in doc:
        if not isinstance(node, dict) or node.get("__type__") != "cc.Node":
            continue
        name = node.get("_name") or ""
        if name not in ("GameWin", "GameFail", "Guide", "TopUI", "HudLayer", "GuideLayer", "HUD"):
            continue
        if resolve(node.get("_parent")).get("_name") not in ("Canvas", "UIRoot", "UI"):
            continue
        seen = set()
        layers = layer(node, 0, (360, 640, 1, 1), [])
        if layers:
            layouts[name] = layers
    return layouts


def add_project_groups(builder):
    groups = defaultdict(list)
    for row in builder.entries.values():
        if row["kind"] not in ("spine", "image", "motion") or row.get("state") in ("blocked", "missing"):
            continue
        f = builder.files[row["file"]]
        kind = group_kind(f["path"])
        if kind:
            groups[(f["project"], kind)].append(row)
    for (pid, kind), items in groups.items():
        if len(items) < 2:
            continue
        builder.entry(
            "combo-" + key(pid, kind),
            pid,
            kind,
            NAMES[kind] + " · 项目素材组合",
            members=[r["id"] for r in items],
            state="candidate",
            summary="按目录和资源名称归类的组件集合，布局、交互和适用条件待复核。",
        )

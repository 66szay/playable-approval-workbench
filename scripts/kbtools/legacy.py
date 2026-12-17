"""Read the legacy source inventories, manifests and immutable knowledge cards.

A connected drive or an absolute path in an old receipt is not an import source.
Only local snapshots underneath the supplied pipeline root may supply bytes.
"""

from __future__ import annotations
from collections import defaultdict
from pathlib import Path, PurePosixPath
import hashlib
import re
from .pack import Builder, read_json, key, distinct, as_source
from .catalog import GUIDE, classify, link_assets, scene_layout

KB = "hope-knowledge"
ART = "hope-art"
GENERATED = "hope-generated"
CURRENT = "current"
BASE = "reference"


def locate(root, path):
    if not path:
        return None
    raw = str(path).replace("\\", "/")
    if raw.startswith("//"):
        return None
    if re.match(r"^[A-Za-z]:", raw):
        rel = next(
            (
                raw[raw.index("/" + mark + "/") + 1 :]
                for mark in ["source-projects", "knowledge-base", "html-playable-workflow", "projects"]
                if "/" + mark + "/" in raw
            ),
            None,
        )
        if not rel:
            return None
    else:
        rel = raw
    if rel.split("/")[0] not in (
        "source-projects",
        "knowledge-base",
        "modules",
        "projects",
        "html-playable-workflow",
    ):
        return None
    return as_source(root, rel)


def import_modules(root):
    docs = []
    for source in ["index.json", "core-art-index.json"]:
        p = root / "modules" / source
        for row in read_json(p)["modules"] if p.is_file() else []:
            doc = read_json(as_source(root / "modules", row["manifest"]))
            if doc["id"] != row["id"]:
                raise ValueError("模块身份不符 " + row["id"])
            docs.append(doc)
    art = root / "modules/ui/core-art/hope-hud-merge-icons/manifest.json"
    if art.exists():
        meta = read_json(art)
        assets = [
            dict(
                v,
                role="primary",
                output=v["file"].removeprefix("modules/"),
                path=v["file"].split("/hope-hud-merge-icons/")[-1],
                kind="image",
            )
            for v in meta["hud_components"] + meta["candidates"]
            if v.get("file")
        ]
        docs.append(
            dict(
                id="module-core-art-hud-icons",
                project_id=ART,
                group="hud",
                category="ui",
                display_name="HUD 组件与资源图标精选",
                category_label="核心美术",
                files=assets,
                usage={"classification": "精选候选，拒用件保留诊断。图标顺序不代表合成等级。"},
            )
        )
    return docs


def verify_current(root, policy):
    current = next(v for v in policy["current_ui_sources"] if v.get("manifest") and "settlement" in v["id"])
    p = as_source(root / "knowledge-base", current["manifest"])
    if hashlib.sha256(p.read_bytes()).hexdigest() != current["manifest_sha256"]:
        raise ValueError("当前 UI 清单摘要与来源政策不符")
    spec = read_json(p)
    for a in spec["preferred_assets"]:
        f = as_source(root / spec["source_project_path"], a["path"])
        if (
            not f.resolve().is_relative_to(root)
            or hashlib.sha256(f.read_bytes()).hexdigest() != a["sha256"]
        ):
            raise ValueError("当前 HUD 或结算原件指纹不符 " + a["path"])
    return spec


def load_hope(root):
    root = Path(root).resolve()
    kb = root / "knowledge-base"
    b = Builder("hope", "合成希望")
    catalog = read_json(kb / "sources/catalog.json")
    knowledge = read_json(kb / "index/projects.json")["projects"]
    gameplay = read_json(kb / "index/gameplay-experience.json")["categories"]
    cases = {case["id"]: case for group in gameplay for case in group["cases"]}
    sources = {r["id"]: r for r in catalog["projects"]}
    for p in knowledge:
        pid = p["id"]
        name = (
            cases.get(pid, {}).get("name")
            or sources.get(pid, {}).get("name")
            or p.get("display_name")
            or p["name"]
        )
        if pid in sources and "订单合成" in sources[pid]["name"]:
            name = "订单合成"
        b.project(
            pid,
            name,
            engine=p.get("creator_version") or p.get("runtime_type") or p["kind"],
            coverage=p.get("coverage"),
            verification=p.get("verification"),
            sourceKind=p["kind"],
        )
    for pid, case in cases.items():
        if pid not in b.projects:
            b.project(pid, case["name"], engine=case.get("runtime"), sourceKind="case")
    for pid, title in [
        (ART, "核心美术精选"),
        (GENERATED, "生成素材记录"),
        (KB, "规范与经验"),
        ("core-art-object-icons", "棋子图标原件"),
    ]:
        b.project(pid, title)
    policy = read_json(kb / "sources/art-policy.json")
    spec = verify_current(root, policy)
    b.projects[spec["project_id"]]["revision"] = spec["source_commit"]
    preferred = {f["file_id"]: f for f in spec["preferred_assets"]}
    docs = import_modules(root)
    module_files, edges, spines, categories = {}, defaultdict(set), {}, defaultdict(set)
    modules = {}
    for doc in docs:
        pid = doc["project_id"]
        if pid not in b.projects:
            b.project(pid, doc.get("project_name", pid))
        for f in doc["files"]:
            fid = f["id"]
            if fid in module_files and module_files[fid][1]["sha256"] != f["sha256"]:
                raise ValueError("模块内同 ID 文件摘要冲突 " + fid)
            module_files.setdefault(fid, (pid, f))
            if f.get("role") == "primary":
                categories[fid].update([doc["category"], doc["group"]])
        for edge in doc.get("dependency_edges", []):
            if edge.get("from") and edge.get("to"):
                edges[edge["from"]].add(edge["to"])
        for sp in doc.get("spine", []):
            spines[sp["file_id"]] = sp
        modules[doc["id"]] = doc
    for k in edges:
        edges[k] = sorted(edges[k])
    print("已核对当前 UI 来源，读取模块", len(modules), flush=True)
    base_records = read_json(kb / "index/files.json")["files"]
    core_records = read_json(kb / "index/core-art-assets.json")["files"]
    ai_records = read_json(kb / "index/generated-assets.json")["files"]
    originals = {
        r["sha256"]: r["archive"]
        for r in read_json(kb / "index/hope-hud-merge-icons.json")["sources"]
        if r.get("archive")
    }
    by_id = {f["id"]: f for f in [*base_records, *core_records, *ai_records]}
    for fid in distinct([*by_id, *module_files]):
        record = by_id.get(fid, {})
        mod_pid, local = module_files.get(fid, (None, {}))
        f = {**local, **record}
        path = f["path"]
        pid = mod_pid or f.get("project_id")
        if pid not in b.projects:
            pid = GENERATED if record.get("art_origin") == "generated" else ART
        source = locate(
            root, record.get("archive_path") or originals.get(f.get("sha256")) or record.get("source_path")
        )
        if (not source or not source.is_file()) and local:
            source = as_source(root / "modules", local["output"])
        if not source and pid in sources:
            archived = locate(root, sources[pid]["snapshot_path"])
            if archived:
                source = as_source(archived, path)
        status = (
            "blocked"
            if "rejected" in str(f.get("usage_status", ""))
            else CURRENT
            if fid in preferred
            else BASE
        )
        if pid in [ART, "core-art-object-icons"] and status == BASE:
            status = "candidate"
        note = f.get("limitation") or f.get("usage_status") or ""
        if pid == GENERATED:
            note = "生成素材，需另核实真实批准记录。"
        if fid in preferred:
            a = preferred[fid]
            note = "指定来源 · " + " / ".join(a["roles"]) + " · " + spec["source_commit"][:12]
        b.file(
            pid,
            path,
            source,
            fid,
            f["sha256"],
            f.get("size") or f.get("bytes"),
            uuid=f.get("uuid"),
            deps=f.get("dependencies"),
            label=f.get("label"),
            tags=f.get("tags"),
            verification=f.get("verification"),
            note=note,
            origin=f.get("art_origin") or f.get("source_kind"),
            state=status,
            priority=90 if fid in preferred else None,
            sourceProject=f.get("project_id") if pid != f.get("project_id") else None,
            dimensions=f.get("dimensions") or f.get("image_dimensions"),
        )
    # An obsolete worktree may be absent even though identical bytes still
    # exist in the same archive. Resolve by exact hash, never by file name.
    recovered = set()
    for row in b.files.values():
        if (
            row.get("missing") == "本地无已核实原件"
            and row["path"].startswith(".kilo/")
            and row.get("sha256") in b.blobs
        ):
            row.pop("missing")
            row["note"] = "历史工作树已移除。通过本库完全相同的 SHA-256 查阅留存副本。"
            row["origin"] = "historical-digest-match"
            recovered.add(row["id"])
    b.warnings = [w for w in b.warnings if w["id"] not in recovered]
    for item in catalog.get("attachments", []):
        local = locate(root, item.get("snapshot_path"))
        if local and local.is_relative_to(kb):
            b.file(
                KB,
                local.relative_to(kb).as_posix(),
                local,
                expected=item.get("sha256"),
                tags=["附件", "历史来源"],
                state=BASE,
            )
    # Keep the derived art distinct from its registered but offline originals.
    local_art = next(
        (v for v in cases.values() if v.get("local_root") == "projects/hope-slide-merge"), None
    )
    if local_art:
        for record in core_records:
            for candidate in record.get("asset_candidates", []):
                target = candidate.get("output", "").replace("\\", "/")
                if not target.startswith(("assets/", "assets-v2/")) or not candidate.get("sha256"):
                    continue
                local = as_source(root / "projects/hope-slide-merge", target)
                if not local.is_file():
                    continue
                b.file(
                    local_art["id"],
                    target,
                    local,
                    expected=candidate["sha256"],
                    tags=["已登记派生件"],
                    origin=record["id"],
                    state=BASE,
                    note="由原始美术派生的独立版本，不替代原件。",
                )
    print("核验资产", len(b.files), "份，按指纹去重后", len(b.blobs), "份", flush=True)

    # Keep the original document and source IDs for traceability. Reports and
    # large raw art live in the separately verified preservation ZIP.
    cards = {}
    for sub, kind in [
        ("cards", "card"),
        ("workflow", "workflow"),
        ("style", "workflow"),
        ("reviews", "workflow"),
        ("iterations", "doc"),
        ("sources/flower-city", "doc"),
        ("imports", "doc"),
        ("projects", "doc"),
    ]:
        for path in sorted((kb / sub).rglob("*")):
            if not path.is_file() or path.suffix.lower() not in {
                ".md",
                ".json",
                ".txt",
                ".png",
                ".jpg",
                ".webp",
            }:
                continue
            rel = path.relative_to(kb).as_posix()
            flags = (
                150
                if path.stem
                in (
                    "hope-current-settlement-style",
                    "hope-synthetic-order-hud-settlement",
                    "gameplay-experience",
                )
                else 20
            )
            cards[rel] = b.file(
                KB,
                rel,
                path,
                section="image" if classify(rel) == "image" else kind,
                state="reference",
                priority=flags,
            )
    for rel in [
        "standards.md",
        "README.md",
        "schema.json",
        "card-evidence.json",
        "sources/art-policy.json",
        "imports/hope-synthetic-order/hud-settlement.json",
        "imports/hope-synthetic-order/motion-source.json",
        "imports/hope-synthetic-order/hud-settlement-source-contact.png",
        "index/gameplay-experience.json",
    ]:
        path = kb / rel
        if path.is_file():
            cards[rel] = b.file(
                KB,
                rel,
                path,
                section="workflow" if rel.endswith(".md") else "doc" if rel.endswith(".json") else "image",
                state="reference",
            )
    index, uuid = link_assets(b, spine=spines, categories=categories, edges=edges)
    for f in spec["preferred_assets"]:
        r = b.files[f["file_id"]]
        if r.get("missing") or r["sha256"] != f["sha256"] or r["path"] != f["path"]:
            raise ValueError("知识包缺少当前 UI 原件 " + f["path"])
    for doc in docs:
        files = [v["id"] for v in doc["files"]]
        primary = [v["id"] for v in doc["files"] if v.get("role") == "primary"]
        entries = ["a-" + k for k in primary if "a-" + k in b.entries]
        issues = doc.get("unresolved_dependencies") or []
        details = {
            "classification": doc.get("classification"),
            "runtimeVerified": doc.get("runtime_verified", False),
            "external": doc.get("external_packages", []),
            "unresolved": issues,
            "version": doc.get("creator_version"),
            "usage": doc.get("usage", {}),
            "group": doc["group"],
            "category": doc["category"],
            "primary": primary,
        }
        label = doc.get("display_name") or doc.get("category_label", doc["category"]) + " · " + doc["group"]
        state = CURRENT if doc["group"] in {"current-hud", "current-settlement"} else BASE
        b.entry(
            doc["id"],
            doc["project_id"],
            "module",
            label,
            files=files,
            members=entries,
            state=state,
            tags=[doc["category"], doc["group"], *doc.get("tags", [])],
            module=details,
            summary="主资源 %d 项，含依赖 %d 项，未解析引用 %d 项。"
            % (len(primary), len(files), len(issues)),
        )
    for group in gameplay:
        for case in group["cases"]:
            reference = case.get("card", "").split("#")[0]
            fid = cards.get(reference)
            b.entry(
                "case-" + key(case["id"], group["name"]),
                case["id"],
                "case",
                case["name"],
                tags=[group["name"], *group.get("keywords", []), *case.get("keywords", [])],
                file=fid,
                summary=case.get("summary"),
                case=case,
                state=BASE,
                priority=60,
            )
    ui_layouts(b, spec, uuid, docs)
    if local_art:
        seq = root / "projects/hope-slide-merge/v3-assets-manifest.json"
        if seq.is_file():
            add_sequences(b, local_art["id"], read_json(seq).get("images", []))
    for row in b.entries.values():
        if row["kind"] == "spine":
            if "hdjl.json" in row["title"]:
                row["title"] = "胜利动画 · hdjl"
            elif "shibai.json" in row["title"]:
                row["title"] = "失败动画 · shibai"
        if row.get("state") == CURRENT:
            row["priority"] = max(row.get("priority", 0), 90)
    b.doc["provenance"] = {
        "source": "合成希望知识库",
        "policy": "HOPE-ART-V2",
        "revision": spec["source_commit"],
        "sourceProjects": len(sources),
        "projectRecords": len(knowledge),
        "fileRecords": len(base_records),
        "modules": len(modules),
        "coreArtRecords": len(core_records),
        "generatedRecords": len(ai_records),
        "gameplayGroups": len(gameplay),
        "cases": sum(len(g["cases"]) for g in gameplay),
        "currentFiles": len(preferred),
        "hashMatches": len(recovered),
        "rights": "本机选型参考。原件授权、使用限制与人工审批不因预览或共享改变。",
    }
    b.doc["policy"] = {
        "settlement": [v["file_id"] for v in preferred.values() if "settlement" in v["roles"]],
        "hud": [v["file_id"] for v in preferred.values() if "hud" in v["roles"]],
    }
    return b


def add_sequences(b, pid, images):
    # Link locally verified derivatives to their distinct source records. A
    # missing master must never be replaced with a cropped atlas or a resize.
    sequences = defaultdict(dict)
    by_path = {f["path"]: f for f in b.files.values() if f["project"] == pid and not f.get("missing")}
    for item in images:
        index, rate = item.get("frame_index"), item.get("fps")
        if not isinstance(index, int) or not isinstance(rate, (int, float)) or not 0 < rate <= 240:
            continue
        filename = item.get("output", "").replace("\\", "/")
        f = by_path.get(filename)
        if not f or f["sha256"] != item.get("sha256"):
            continue
        alias = re.sub(r"\d+$", "", item.get("alias") or PurePosixPath(filename).stem)
        sequences[(alias, rate)][index] = f["id"]
    for (alias, rate), frames in sequences.items():
        ids = [frames[i] for i in sorted(frames)]
        if len(ids) < 2 or sorted(frames) != list(range(len(frames))):
            continue
        name = "合成收集反馈" if alias == "mergeFx" else alias
        track = dict(
            target=name,
            property="spriteFrame",
            type="sequence",
            channels=[{"_times": [i / rate for i in range(len(ids))]}],
            frames=[{"file": fid} for fid in ids],
        )
        b.entry(
            "sequence-" + key(pid, alias),
            pid,
            "effect",
            name + " · " + str(len(ids)) + " 帧",
            members=["a-" + fid for fid in ids],
            files=ids,
            thumb=ids[len(ids) // 3],
            state=BASE,
            priority=80,
            tags=["特效", "帧序列", str(rate) + " fps", alias],
            summary="已登记的独立派生序列，按 v3-assets-manifest.json 核对顺序、帧率和每帧指纹。保留原始来源索引。",
            preview=dict(
                type="clip",
                duration=len(ids) / rate,
                speed=1,
                wrap_mode=0,
                tracks=[track],
                fidelity="项目导出帧序列 · " + str(rate) + " fps · 不是未裁切的源文件",
            ),
        )


def ui_layouts(b, spec, uuid, docs):
    scene = spec["source_scene"]["file_id"]
    if b.files[scene].get("missing") or b.files[scene]["sha256"] != spec["source_scene"]["sha256"]:
        raise ValueError("订单合成场景与登记版本不一致")
    pid = spec["project_id"]
    layouts = scene_layout(b, scene, uuid)

    def create(identity, title, kind, layers, files, area, tags):
        refs = distinct([*files, *[l.get("file") for l in layers]])
        members = ["a-" + fid for fid in refs if "a-" + fid in b.entries]
        if not layers:
            raise ValueError("组合缺少源场景布局 " + identity)
        b.entry(
            "combo-" + identity,
            pid,
            kind,
            title,
            files=refs,
            members=members,
            priority=240,
            summary="来自订单合成原件与场景节点。按设计坐标组合，文字为源场景示例，预览不代表目标玩法已接入。",
            tags=tags,
            state=CURRENT,
            preview={"type": "layout", "layers": layers, "area": area, "scene": b.files[scene]["path"]},
        )

    def by_role(role):
        return [v["file_id"] for v in spec["preferred_assets"] if role in v["roles"]]

    for part, title, identity in [
        ("GameWin", "胜利结算 · 奖励与双按钮", "win"),
        ("GameFail", "失败结算 · 重玩与下载", "fail"),
    ]:
        layers = layouts[part]
        if not {l["file"] for l in layers if "file" in l}.issubset(set(by_role("settlement"))):
            raise ValueError("结算组合引用了清单外文件")
        create(
            identity,
            title,
            "settlement",
            layers,
            by_role("settlement"),
            [0, 0, 720, 1280],
            ["当前", "结算", "Spine", "胜利" if part == "GameWin" else "失败", "settlement"],
        )
    hud = layouts["TopUI"]
    create(
        "hud",
        "顶部 HUD · 体力、金币与倒计时",
        "hud",
        hud,
        by_role("hud"),
        [0, 0, 720, 216],
        ["当前", "HUD", "头像", "时钟", "体力栏", "金币栏", "Logo"],
    )
    hints = [l for l in hud if "/LOGO/" in l["source"]]
    create(
        "download",
        "下载引导 · 品牌、按钮与手指",
        "guide",
        hints,
        [],
        [446, 0, 280, 234],
        ["手指", "下载", "引导", "CTA"],
    )
    create(
        "finger",
        "操作引导 · 手指与目标位置",
        "guide",
        layouts["Guide"],
        [],
        [222, 524, 340, 308],
        ["指引", "手势", "教学"],
    )
    for doc in docs:
        if doc["category"] != "ui" or doc["group"].startswith("current-"):
            continue
        images = [
            f
            for f in doc["files"]
            if f.get("role") == "primary"
            and classify(f["path"]) == "image"
            and b.files[f["id"]].get("state") != "blocked"
        ]
        if not images:
            continue
        kind = {"hud": "hud", "system-ui": "ui", "buttons-icons": "ui"}.get(doc["group"])
        if (
            kind == "ui"
            and doc["group"] == "buttons-icons"
            and doc["project_id"] != "core-art-object-icons"
        ):
            continue
        if not kind:
            continue
        items = ["a-" + f["id"] for f in images]
        label = doc.get("display_name") or {"hud": "历史 HUD 组件", "system-ui": "引导与弹窗组件"}.get(
            doc["group"], "棋子图标"
        )
        b.entry(
            "set-" + key(doc["id"]),
            doc["project_id"],
            kind,
            label,
            members=items,
            state=BASE,
            tags=[doc["group"]],
            summary="原模块组件集合，按源文件列出。实际层级与触发时点需回到源工程核对。",
        )
    guide = defaultdict(list)
    for fid, f in b.files.items():
        if f["project"] == pid or not GUIDE.search(f["path"]):
            continue
        if (
            "a-" + fid in b.entries
            and b.entries["a-" + fid]["kind"] in ("image", "motion", "spine")
            and not f.get("missing")
        ):
            guide[f["project"]].append("a-" + fid)
    for project, items in guide.items():
        b.entry(
            "guide-" + key(project),
            project,
            "guide",
            "引导素材 · " + b.projects[project]["name"],
            members=items,
            tags=["手指", "指引", "guide"],
            state=BASE,
            summary="历史项目引导素材。文件名索引，具体启用方式需复查源码。",
        )

"""Build both outputs from standard TS project inputs, in a single local transaction."""
from io import BytesIO
import json
from pathlib import Path
import tempfile

from zipfile import ZipFile

from . import build, cocos_mobile, creator_preview, fingerprint, iteration, local_graph, stages, workspace
from .audit_html import DEFAULT_MAX_HTML_BYTES, inspect_bytes
from .workspace import require

FORMAT = "local-ts-web-mobile-v1"


def candidate(target: Path, entry: str, raw: bytes, source: str, limit: int | None = None) -> build.Candidate:
    from . import workbench
    workspace.require_full(raw)
    require(workbench.inspect_package(raw)["engine"] == "cocos", "无法识别原生 Cocos 预览")
    report = inspect_bytes(raw, entry, DEFAULT_MAX_HTML_BYTES if limit is None else limit)
    require(not report["codes"], f"预览未通过审计 · {report['codes']}")
    return build.Candidate(target, raw, {
        "schema_version": 2, "inputs": [{"path": "Creator", "sha256": source}], "assets": [],
        "output": {"path": entry, "sha256": build.digest(raw), "bytes": len(raw)}, "audit": report})


def guard(root: Path) -> dict:
    folder, archive, record = destinations(root)
    if not any(p.exists() for p in (folder, archive, record)):
        return {}
    require(folder.is_dir() and archive.is_file() and record.is_file(), "保留原有构建，请先核对来源")
    receipt = workspace.read_json(record)
    require(receipt.get("format") in (FORMAT, "creator-3.8.8-web-mobile") and receipt.get("zipSha256") == build.digest(archive.read_bytes()),
            "源包被改写，保留现场")
    seen = {}
    for file in folder.rglob("*"):
        require(not workspace.linked(file), "禁止使用链接覆盖构建目录")
        if file.is_file():
            seen[file.relative_to(folder).as_posix()] = build.digest(file.read_bytes())
    require(receipt["files"] == seen, "构建目录已有额外修改，保留现场")
    with ZipFile(archive) as z:
        require(len(z.namelist()) == len(seen) and set(z.namelist()) == set(seen)
                and all(build.digest(z.read(k)) == v for k, v in seen.items()), "源包与目录不一致")
    return receipt


def destinations(root: Path) -> list[Path]:
    return [build.local_path(root, "build/" + name) for name in
            ("web-mobile", "web-mobile.zip", "web-mobile.manifest.json")]


def publish(root: Path, doc: dict, manifest: bytes, target: Path, current: str, title: str,
            branch: str | None, host: Path | None, limit: int | None, offline: bool) -> dict:
    dest = destinations(root)
    previous = guard(root)
    folder = build.local_path(root, "temp/playable")
    folder.mkdir(parents=True, exist_ok=True)
    source = fingerprint.fingerprint(root)["inputFingerprint"]
    files, meta = local_graph.compile_project(root, offline=offline)
    require(meta["inputFingerprint"] == source, "读取期间源码已变化")
    archive = cocos_mobile.archive(files)
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        base = Path(temp)
        staged = [base / p.name for p in dest]
        staged[1].write_bytes(archive)
        with ZipFile(BytesIO(archive)) as package:
            require(set(package.namelist()) == set(files), "ZIP 不完整")
            for name, content in files.items():
                path = build.local_path(staged[0], name)
                path.parent.mkdir(parents=True, exist_ok=True)
                data = package.read(name)
                require(data == content, f"ZIP 内容不匹配 · {name}")
                path.write_bytes(data)
        html = creator_preview.pack(staged[0])
        stage_config = build.local_path(root, "settings/v2/packages/playable-stages.json")
        if stage_config.is_file():
            stage_info = stages.validate(workspace.read_json(stage_config))
            meta["levels"] = [level["id"] for level in stage_info["stages"]]
            html = stages.render(html.decode("utf8"), stage_info)
        result = candidate(target, target.relative_to(root).as_posix(), html, source, limit)
        iteration.check_history(doc, current, result.report["output"]["sha256"], branch)
        observations = cocos_mobile.smoke(staged[0], files, meta)
        proof = iteration.check_candidate(root, result, "local-ts", host)
        desc = dict(format=FORMAT, **meta, observations=observations, preview=result.report["output"],
                    zipSha256=build.digest(archive), zipBytes=len(archive),
                    files={k:build.digest(v) for k,v in sorted(files.items())})
        result.report["nativeDelivery"] = {"zipSha256":desc["zipSha256"], "version":meta["version"]}
        staged[2].write_bytes(json.dumps(desc, ensure_ascii=False, indent=2).encode())
        dest[0].parent.mkdir(exist_ok=True)
        require(guard(root) == previous and fingerprint.fingerprint(root)["inputFingerprint"] == source, "验收期间输入变化")
        old, new = [], []
        try:
            for p in dest:
                if p.exists():
                    backup = base / ("old-" + p.name)
                    p.rename(backup)
                    old.append((p, backup))
            for p, tmp in zip(dest, staged, strict=True):
                tmp.rename(p)
                new.append((p, tmp))
            guard(root)
            result_info = iteration.commit(root, doc, manifest, result, current, title, branch, proof)
        except (OSError, ValueError, KeyError, TypeError):
            for p, tmp in reversed(new):
                p.rename(tmp)
            for p, backup in old:
                backup.rename(p)
            raise
    return dict(**result_info, status="published", compiler=meta["compiler"], directory=str(dest[0]),
                archive=str(dest[1]), zipSha256=desc["zipSha256"], zipBytes=len(archive))

"""Versioned, content-addressed interchange shared with the standalone workbench."""

from __future__ import annotations
from collections import Counter
from hashlib import sha256
from pathlib import Path, PurePosixPath
import base64
import json
import math
import re
import tempfile
import zipfile

FORMAT = "playable-knowledge"
MAX_FILE = 128 * 1024 * 1024
MAX_TOTAL = 1024 * 1024 * 1024
MAX_MANIFEST = 48 * 1024 * 1024
KINDS = (
    "image",
    "model",
    "spine",
    "effect",
    "motion",
    "audio",
    "video",
    "hud",
    "guide",
    "settlement",
    "ui",
    "module",
    "script",
    "scene",
    "sdk",
    "case",
    "card",
    "workflow",
    "doc",
    "file",
)
ID = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,159}$")
DIGEST = re.compile("[0-9a-f]{64}")
STATES = ("current", "reference", "candidate", "missing", "blocked")
TEXT = {
    ".js",
    ".ts",
    ".json",
    ".meta",
    ".md",
    ".anim",
    ".scene",
    ".txt",
    ".atlas",
    ".css",
    ".prefab",
    ".mtl",
    ".effect",
    ".html",
    ".xml",
    ".cjs",
    ".mjs",
    ".psd",
}
PROHIBITED = {
    ".exe",
    ".dll",
    ".msi",
    ".lnk",
    ".bat",
    ".cmd",
    ".ps1",
    ".vbs",
    ".url",
    ".db",
    ".com",
    ".so",
    ".pfx",
    ".key",
    ".pem",
    ".env",
    ".p12",
    ".jks",
}


def key(*parts):
    return sha256("\0".join(str(v) for v in parts).encode()).hexdigest()[:24]


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def encode(obj, pretty=False):
    return json.dumps(
        obj,
        sort_keys=True,
        separators=None if pretty else (",", ":"),
        indent=2 if pretty else None,
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf8")


def save_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encode(value, True) + b"\n")


def id_check(value):
    if not isinstance(value, str) or value == "__proto__" or not ID.fullmatch(value):
        raise ValueError("标识无效 " + str(value)[:160])
    return value


def safe_path(value):
    if not isinstance(value, str) or not value or len(value) > 1600 or re.search(r"[\x00-\x1f\\:]", value):
        raise ValueError("文件路径无效 " + str(value)[:160])
    if any(x in {"", ".", ".."} for x in value.split("/")):
        raise ValueError("文件路径越界 " + value[:160])
    return value


def portable_name(value):
    out = []
    for part in safe_path(value).split("/"):
        name = re.sub(r'[<>:"|?*]', "_", part).strip(" .")
        if not name or re.match(r"^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)", name, re.I):
            name = "_" + name
        out.append(name)
    return "/".join(out)


def as_source(root, relative):
    rel = safe_path(relative)
    p = root / rel
    if not p.resolve().is_relative_to(root.resolve()):
        raise ValueError("资源超出来源目录 " + rel)
    return p


def distinct(values):
    return list(dict.fromkeys(v for v in values if v))


def metadata(**values):
    return {k: v for k, v in values.items() if v is not None and v != "" and v != [] and v != {}}


def validate(doc):
    if not isinstance(doc, dict) or doc.get("format") != FORMAT or doc.get("version") != 1:
        raise ValueError("需要 playable-knowledge v1 知识库")
    id_check(doc["id"])
    if not isinstance(doc.get("name"), str) or not doc["name"].strip():
        raise ValueError("库名不能为空")

    def index(section):
        rows = doc[section]
        if not isinstance(rows, list) or len(rows) > 50000:
            raise ValueError("无效列表 " + section)
        if not all(isinstance(row, dict) for row in rows):
            raise ValueError("不完整的记录 " + section)
        result = {id_check(row["id"]): row for row in rows}
        if len(rows) != len(result):
            raise ValueError("重复 ID " + section)
        return result

    projects, files, entries = (index(s) for s in ("projects", "files", "entries"))
    for p in projects.values():
        if not isinstance(p.get("name"), str) or not p["name"].strip():
            raise ValueError("来源项目名为空")

    def strings(row, key):
        values = row.get(key, [])
        if not isinstance(values, list) or not all(isinstance(a, str) for a in values):
            raise ValueError("无效列表 " + key)
        return values

    blobs = {}
    for f in files.values():
        safe_path(f["path"])
        if f["project"] not in projects:
            raise ValueError("未知项目 " + f["project"])
        for ref in strings(f, "links"):
            if ref not in files:
                raise ValueError("缺少依赖文件 " + ref)
        if f.get("state", "candidate") not in STATES:
            raise ValueError("文件状态无效")
        if f.get("missing"):
            continue
        if (
            not DIGEST.fullmatch(f["sha256"])
            or not isinstance(f["size"], int)
            or not 0 <= f["size"] <= MAX_FILE
        ):
            raise ValueError("文件摘要或大小无效 " + f["path"])
        if blobs.setdefault(f["sha256"], f["size"]) != f["size"]:
            raise ValueError("同摘要大小不一致")
    if sum(blobs.values()) > MAX_TOTAL:
        raise ValueError("库超过 1 GiB，请按项目拆分")
    for row in entries.values():
        if (
            row["kind"] not in KINDS
            or row["project"] not in projects
            or not isinstance(row.get("title"), str)
            or not row["title"].strip()
        ):
            raise ValueError("分类或来源项目无效 " + row["id"])
        if row.get("state", "candidate") not in STATES:
            raise ValueError("条目状态无效")
        strings(row, "tags")
        if not isinstance(row.get("summary", ""), str):
            raise ValueError("条目说明格式无效")
        if row.get("manualGroup") and len(strings(row, "members")) < 2:
            raise ValueError("组合需要至少两个条目")
        refs = [*strings(row, "files"), row.get("file"), row.get("thumb")]
        preview = row.get("preview", {})
        if not isinstance(preview, dict):
            raise ValueError("无效预览记录")

        def valid_coordinates(seq):
            return len(seq) == 4 and all(type(v) in (float, int) and math.isfinite(v) for v in seq)

        if preview.get("type") == "spine":
            if (
                not isinstance(preview.get("version"), str)
                or not isinstance(preview.get("pages"), list)
                or len(preview["pages"]) > 64
            ):
                raise ValueError("Spine版本或图集记录不完整")
            if not all(
                isinstance(p, dict) and p.get("name") and p.get("file") in files for p in preview["pages"]
            ):
                raise ValueError("纹理页不完整")
        if preview.get("type") == "layout":
            area = preview["area"]
            if not valid_coordinates(area) or min(area[2:]) <= 0 or len(preview["layers"]) > 500:
                raise ValueError("无效的设计坐标或图层数")
            for layer in preview["layers"]:
                if not valid_coordinates([layer[k] for k in ("x", "y", "w", "h")]):
                    raise ValueError("无效的图层坐标")
                if (
                    layer.get("skeleton")
                    and entries.get(layer["skeleton"], {}).get("preview", {}).get("type") != "spine"
                ):
                    raise ValueError("组合缺少骨骼条目")
        if preview.get("type") == "particle":
            if not isinstance(preview.get("emitters"), list) or len(preview["emitters"]) > 128:
                raise ValueError("粒子数量超限")
            refs.extend(t.get("texture", {}).get("file") for t in preview["emitters"])
        if preview.get("type") == "clip":
            if not isinstance(preview.get("tracks"), list) or len(preview["tracks"]) > 2048:
                raise ValueError("轨道数量超限")
            for track in preview["tracks"]:
                refs.extend(v.get("file") for v in track.get("frames", []) if v)
        refs += [preview.get("atlas")] + [p["file"] for p in preview.get("pages", [])]
        refs += [p.get("file") for p in preview.get("layers", [])]
        for fid in refs:
            if fid and fid not in files:
                raise ValueError("找不到文件 " + fid)
        for member in strings(row, "members"):
            if member not in entries:
                raise ValueError("找不到组合成员 " + member)
    return blobs


def blob_path(sha):
    return "blobs/" + sha


def verify(path):
    with zipfile.ZipFile(path) as z:
        infos = z.infolist()
        if len(infos) > 50020 or len({i.filename for i in infos}) != len(infos):
            raise ValueError("ZIP 文件数或重名异常")
        for i in infos:
            safe_path(i.filename.rstrip("/"))
            if not i.is_dir() and i.filename != "knowledge.json" and not i.filename.startswith("blobs/"):
                raise ValueError("压缩包包含未登记文件")
            if i.flag_bits & 1 or i.compress_type not in (0, 8) or i.file_size > MAX_FILE:
                raise ValueError("不支持的压缩项 " + i.filename)
        if z.getinfo("knowledge.json").file_size > MAX_MANIFEST:
            raise ValueError("索引超过 48 MiB")
        doc = json.loads(z.read("knowledge.json"))
        blobs = validate(doc)
        if {i.filename for i in infos if i.filename.startswith("blobs/") and not i.is_dir()} != {
            blob_path(s) for s in blobs
        }:
            raise ValueError("包内数据与索引不符")
        for sha, size in blobs.items():
            i = z.getinfo(blob_path(sha))
            if i.file_size != size or sha256(z.read(i)).hexdigest() != sha:
                raise ValueError("数据校验失败 " + sha)
        return summary(doc, blobs)


def summary(doc, blobs=None):
    if blobs is None:
        blobs = validate(doc)
    return {
        "id": doc["id"],
        "name": doc["name"],
        "projects": len(doc["projects"]),
        "entries": len(doc["entries"]),
        "files": len(doc["files"]),
        "blobs": len(blobs),
        "bytes": sum(blobs.values()),
        "missing": sum(bool(f.get("missing")) for f in doc["files"]),
        "states": dict(Counter(e.get("state", "candidate") for e in doc["entries"])),
        "byKind": dict(Counter(e["kind"] for e in doc["entries"])),
        "manifestSha256": sha256(encode(doc)).hexdigest(),
    }


class Builder:
    def __init__(self, identity, name, engine="mixed"):
        self.doc = {"format": FORMAT, "version": 1, "id": identity, "name": name, "engine": engine}
        self.projects, self.files, self.entries, self.blobs = {}, {}, {}, {}
        self.warnings = []

    def project(self, pid, name, **attrs):
        self.projects[pid] = metadata(id=pid, name=name, **attrs)

    def file(self, pid, path, source, fid=None, expected=None, size=None, **attrs):
        fid = fid or "file-" + key(pid, path)
        if fid in self.files:
            if expected and self.files[fid].get("sha256") != expected:
                raise ValueError("重复文件标识指向不同内容 " + fid)
            return fid
        problem = None
        path = safe_path(path)
        if isinstance(source, bytes):
            actual_size = len(source)
        else:
            actual_size = source.stat().st_size if source and source.is_file() else None
        if PurePosixPath(path).suffix.lower() in PROHIBITED:
            problem = "仅保留受限文件索引"
        elif actual_size is None:
            problem = "本地无已核实原件"
        elif actual_size > MAX_FILE:
            problem = "大型源文件保留在本地快照"
        else:
            data = source if isinstance(source, bytes) else source.read_bytes()
            actual = sha256(data).hexdigest()
            if expected and actual != expected:
                problem = "原件指纹与索引不符"
            else:
                self.blobs.setdefault(actual, source)
                expected = actual
        if problem:
            self.warnings.append({"project": pid, "path": path, "reason": problem, "id": fid})
        self.files[fid] = metadata(
            id=fid,
            project=pid,
            path=path,
            sha256=expected,
            size=(size or actual_size or 0) if problem else actual_size,
            missing=problem,
            **attrs,
        )
        return fid

    def entry(self, eid, pid, kind, title, *, file=None, files=(), members=(), **attrs):
        if eid in self.entries:
            raise ValueError("重复条目 " + eid)
        record = metadata(
            id=eid,
            project=pid,
            kind=kind,
            title=title,
            file=file,
            files=distinct([file, *files]),
            members=distinct(members),
            **attrs,
        )
        if file and self.files[file].get("missing"):
            record["state"] = "missing"
        self.entries[eid] = record
        return eid

    def manifest(self):
        self.doc.update(
            projects=list(self.projects.values()),
            files=list(self.files.values()),
            entries=list(self.entries.values()),
        )
        return self.doc

    def write(self, path, replace=False):
        path = Path(path)
        report_file = path.with_suffix(".report.json")
        if path.suffix.lower() != ".zip":
            raise ValueError("请使用 .playkb.zip 文件名")
        if (path.exists() or report_file.exists()) and not replace:
            raise ValueError("输出已存在，请换名或显式传入 --replace")
        if replace and report_file.exists() and not path.exists():
            raise ValueError("目录中存在同名报告，未覆盖")
        doc = self.manifest()
        if len(encode(doc)) > MAX_MANIFEST:
            raise ValueError("索引超过 48 MiB，请按项目拆分")
        wanted = validate(doc)
        path.parent.mkdir(exist_ok=True, parents=True)
        with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
            temp = Path(tmp) / "pack.zip"
            with zipfile.ZipFile(temp, "x") as z:

                def put(name, data, compress):
                    info = zipfile.ZipInfo(name, (2000, 1, 1, 0, 0, 0))
                    z.writestr(
                        info,
                        data,
                        compress_type=zipfile.ZIP_DEFLATED if compress else zipfile.ZIP_STORED,
                        compresslevel=5 if compress else None,
                    )

                put("knowledge.json", encode(doc), True)
                for sha in sorted(wanted):
                    source = self.blobs[sha]
                    data = source if isinstance(source, bytes) else source.read_bytes()
                    if sha256(data).hexdigest() != sha:
                        raise ValueError("打包时原件有变动 " + sha)
                    put(blob_path(sha), data, isinstance(source, bytes) or source.suffix.lower() in TEXT)
            report = verify(temp)
            if path.exists() and replace:
                if verify(path)["id"] != doc["id"]:
                    raise ValueError("替换时库标识不同，保留原件")
                suffix = ".previous-" + key(path.stat().st_mtime_ns)
                prior = path.with_name(path.name + suffix)
                old_report = report_file.with_name(report_file.name + suffix)
                if prior.exists() or old_report.exists():
                    raise ValueError("历史版本已存在")
                if report_file.exists():
                    report_file.rename(old_report)
                try:
                    path.replace(prior)
                    temp.rename(path)
                except Exception:
                    if prior.exists() and not path.exists():
                        prior.rename(path)
                    if old_report.exists():
                        old_report.rename(report_file)
                    raise
            else:
                temp.rename(path)
        report.update(archiveBytes=path.stat().st_size, warnings=self.warnings)
        save_json(report_file, report)
        return report


def embed(workbench, library, output, start_open=True):
    """No script from a library is executed. Base64 is sliced only when an entry is opened."""
    report = verify(library)
    output = Path(output)
    if output.exists():
        raise ValueError("工作台输出已存在，请更换路径")
    marker = b"<!-- WORKBENCH_KNOWLEDGE -->"
    html = Path(workbench).read_bytes()
    if html.count(marker) != 1:
        raise ValueError("请使用支持知识库的未嵌入工作台")
    if library.stat().st_size > 450 * 1024 * 1024:
        raise ValueError("单文件版建议小于 450 MiB，较大库请使用 ZIP 导入")
    output.parent.mkdir(parents=True, exist_ok=True)
    start, end = html.split(marker)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        file = Path(tmp) / "embedded.html"
        with file.open("wb") as out, library.open("rb") as stream:
            out.write(start)
            out.write(
                (
                    '<div hidden id="kb-seed" data-open="%d" data-size="%d" data-signature="%s">'
                    % (int(start_open), library.stat().st_size, report["manifestSha256"])
                ).encode()
            )
            while data := stream.read(3 * 1024 * 1024):
                out.write(
                    b'<script type="application/octet-stream">' + base64.b64encode(data) + b"</script>"
                )
            out.write(b"</div>" + end)
        file.rename(output)
    return {"path": str(output), "bytes": output.stat().st_size, "library": report["name"]}

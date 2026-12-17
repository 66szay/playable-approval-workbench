"""Generate a local, searchable index of installed knowledge and project routes."""

from datetime import datetime
from pathlib import Path
import json
import re
import tempfile
from urllib.parse import quote

from .operations import audit, project_index
from .pack import read_json
from .projects import load_manifest, ROUTES


def write_generated(folder, name, data, signature):
    target = folder / name
    if target.is_symlink() or not target.resolve().is_relative_to(folder.resolve()):
        raise ValueError("索引文件路径无效")
    if target.exists():
        with target.open("rb") as before:
            if signature not in before.read(400):
                raise ValueError("已有非自动生成文件，保留原件 " + name)
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        entry = Path(temp) / "index.tmp"
        entry.write_bytes(data)
        entry.replace(target)


def refresh(root):
    root = Path(root).resolve()
    center = root / "knowledge-center"
    if not center.resolve().is_relative_to(root):
        raise ValueError("知识库中心超出管线目录")
    center.mkdir(exist_ok=True, parents=True)
    reports = center / "reports"
    if not reports.resolve().is_relative_to(center.resolve()):
        raise ValueError("报告目录无效")
    reports.mkdir(exist_ok=True)
    status = audit(root)
    projects = project_index(root)
    configuration = center / "center.json"
    config = read_json(configuration) if configuration.exists() else {}
    report = dict(
        format="playable-knowledge-portal",
        version=1,
        generated=datetime.now().astimezone().isoformat(timespec="seconds"),
        workbench=config.get("version"),
        routes=ROUTES,
        **projects,
        audit=status,
    )
    previous = reports / "inventory.json"
    if previous.exists() and read_json(previous).get("format") != "playable-knowledge-portal":
        raise ValueError("已有其他来源的 inventory.json")
    report_data = json.dumps(report, ensure_ascii=False, indent=2).encode("utf8")
    for lib in status["libraries"]:
        if "error" in lib:
            continue
        doc = load_manifest(root / lib["path"])
        lib["href"] = quote(Path(lib["path"]).relative_to("knowledge-center").as_posix(), safe="/")
        lib["cover"] = []
        for k in ("settlement", "spine", "effect", "guide", "model"):
            candidates = [
                e
                for e in doc["entries"]
                if e.get("kind") == k
                and e.get("state") not in {"blocked", "missing"}
                and isinstance(e.get("poster"), str)
                and len(e["poster"]) < 600000
                and re.fullmatch(r"data:image/(?:webp|png);base64,[A-Za-z0-9+/=]+", e["poster"])
            ]
            candidates.sort(
                key=lambda e: (k == "spine" and e.get("state") == "current", -e.get("priority", 0))
            )
            if candidates:
                lib["cover"].append({"title": candidates[0]["title"], "src": candidates[0]["poster"]})
        for html in sorted((center / "workbench").glob("*.html")):
            with html.open("rb") as stream:
                marker = b'data-signature="' + lib["manifestSha256"].encode() + b'"'
                if marker in stream.read(8 * 1024**2):
                    lib["open"] = "workbench/" + quote(html.name)
                    break
    report["examples"] = [
        {"name": label, "url": "examples/" + quote(name)}
        for label, name in [
            ("订单界面选型库", "订单界面.playkb.zip"),
            ("界面工作流", "订单界面工作流.zip"),
            ("订单合成项目库", "订单合成-项目库.playkb.zip"),
            ("项目工作流", "订单合成-工作流.zip"),
        ]
        if (center / "examples" / name).is_file()
    ]
    report["verified"] = (reports / "验收报告.html").is_file()
    report["guide"] = (center / "README.md").is_file()
    report["legacy"] = (root / "knowledge-base/README.md").is_file()
    report["full"] = (center / "workbench/playable-workbench.html").is_file()
    report["lite"] = (center / "workbench/playable-workbench-lite.html").is_file()
    source = Path(__file__).with_name("portal.html").read_text("utf8")
    raw = json.dumps(report, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
    page = source.replace("<!-- PORTAL_DATA -->", raw)
    write_generated(center, "index.html", page.encode("utf8"), b"<!-- playable-knowledge-portal v1 -->")
    write_generated(reports, "inventory.json", report_data, b'"playable-knowledge-portal"')
    return {
        "index": str(center / "index.html"),
        "projects": len(projects["projects"]),
        "engines": projects["engines"],
        "libraries": len(status["libraries"]),
        "issues": status["issues"],
    }

"""Local Cocos build transaction. No preview is visible to the scanner until QA succeeds."""
from __future__ import annotations

from contextlib import contextmanager
import os
from pathlib import Path
import tempfile

from . import build, fingerprint, preview, project_versions as versions, workspace
from .audit_html import inspect_bytes
from .workspace import atomic, contents, read_json, require

def host_path(explicit: Path | None) -> Path | None:
    if explicit or os.environ.get("V2_WORKBENCH"):
        return Path(explicit or os.environ["V2_WORKBENCH"]).resolve(strict=True)
    host = Path(__file__).resolve().parents[2] / "playable-approval-workbench/distribution/playable-workbench.html"
    return host if host.is_file() else None


def baseline(root: Path, expected: str | None, parent: str | None) -> tuple[dict, bytes, Path, str]:
    doc, manifest, target = workspace.state(root, expected)
    require(not doc["archived"], "工程已归档")
    base = workspace.current(doc)
    actual = base["versionId"] if base else "root"
    require(parent is None or actual == parent, "开发父版本已变化，请重新核对")
    previous = contents(target)
    require((build.digest(previous) if previous is not None else None) == (base["sha256"] if base else None),
            "工作台当前包与入口不符，已保留现场。先核对手工改动、历史恢复与实际 entry")
    return doc, manifest, target, actual


def verify_cocos(root: Path, status: dict, limit: int | None) -> dict:
    target = workspace.entry(root, status["entry"])
    report = read_json(build.local_path(root, target.with_name("build-manifest.json").relative_to(root).as_posix()))
    data = target.read_bytes()
    require(status["aligned"] and report["output"] == {
        "path": status["entry"], "bytes": len(data), "sha256": build.digest(data)
    } and not inspect_bytes(data, status["entry"], limit)["codes"], "Creator 入口与版本库或构建清单不符")
    require(report["inputs"] == [{"path": "Creator", "sha256": fingerprint.fingerprint(root)["inputFingerprint"]}],
            "Creator 构建输入已变化，请重新构建")
    result = dict(status="matched", output=report["output"], project=status,
                  runtime_status="not-tested", creator_rebuilt=False)
    if report.get("nativeDelivery"):
        from .creator_delivery import guard
        mobile = guard(root)
        require(mobile and mobile["preview"] == report["output"]
                and mobile["zipSha256"] == report["nativeDelivery"]["zipSha256"]
                and mobile["inputFingerprint"] == report["inputs"][0]["sha256"],
                "Creator ZIP、构建目录、场景输入或预览不匹配")
        result["mobile"] = dict(path="build/web-mobile.zip", sha256=mobile["zipSha256"], bytes=mobile["zipBytes"])
    return result


def check_candidate(root: Path, candidate: build.Candidate, kind: str, host: Path | None) -> dict:
    from playwright.sync_api import Error as BrowserError
    browser_host = host_path(host)
    require(browser_host or kind != "cocos", "Creator 参数审计需要完整版工作台，请指定 --workbench 或 V2_WORKBENCH")
    folder = build.local_path(root, "temp/playable")
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as scratch:
        path = Path(scratch) / candidate.target.name
        path.write_bytes(candidate.raw)
        try:
            result = preview.observe(path, host=browser_host, creator=True)
        except BrowserError as exc:
            raise ValueError(f"WB_RUNTIME: {exc}") from exc
        preview.validate(path, result, max_bytes=candidate.report["audit"]["max_bytes"])
        require(result["sha256"] == candidate.report["output"]["sha256"], "验收过程中候选内容已变动")
        return dict(result)


@contextmanager
def iteration_lock(root: Path):
    require(build.local_path(root, ".workbench/project.json").is_file(), "项目未绑定，请先核对并用 bind 接入")
    lock = build.local_path(root, ".workbench/.playable-build")
    try:
        stream = lock.open("x", encoding="utf8")
    except FileExistsError:
        raise ValueError("已有构建正在进行，请核对 .workbench/.playable-build") from None
    try:
        with stream:
            stream.write(str(os.getpid()))
        yield
    finally:
        lock.unlink(missing_ok=True)


def commit(root: Path, doc: dict, manifest: bytes, candidate: build.Candidate, parent: str,
           title: str, branch: str | None, proof: dict) -> dict:
    target, report = candidate.target, candidate.report
    digest = report["output"]["sha256"]
    qa = "build/验收/" + digest[:12]
    receipt = build.local_path(root, candidate.receipt.relative_to(root).as_posix())
    audit = proof.pop("workbench", None)
    source = build.digest(versions.text(report["inputs"]))
    evidence = {**proof, "source": source, "output": report["output"], "engineType": workspace.engine(root, doc),
                "inputs": report["inputs"], "maxBytes": report["audit"]["max_bytes"]}
    if audit:
        evidence["groups"] = audit["groups"]
    files = {receipt: versions.text(report)}
    provenance = "输入 SHA256 " + source
    files[build.local_path(root, qa + "/pipeline.json")] = versions.text(evidence)
    if audit:
        files[build.local_path(root, qa + "/pipeline-params.json")] = versions.text(audit)
    files[target] = candidate.raw
    saved = {path: contents(path) for path in files}
    active = workspace.current(doc)
    previous = saved[target]
    require(versions.load(root)[1] == manifest and workspace.entry(root) == target and
            (build.digest(previous) if previous is not None else None) == (active["sha256"] if active else None),
            "验收期间入口或工程基线已变动")
    changed = saved[target] != candidate.raw
    written: list[Path] = []
    try:
        for path, data in files.items():
            if saved[path] == data:
                continue
            require(contents(path) == saved[path], f"文件被另一任务修改 · {path}")
            atomic(path, data)
            written.append(path)
        if changed:
            versions.register(root, [target], title, parent, branch=branch, author="Agent",
                              source=provenance, note=f"{title} · {qa}/pipeline.json",
                              expected={"manifest": manifest, "sha256": digest})
    except (OSError, ValueError, TypeError, KeyError):
        # A concurrent scanner may have recorded the just-published entry. Never undo its work.
        latest, raw = versions.load(root)
        now = workspace.current(latest)
        if not (raw != manifest and now and now["sha256"] == digest and
                now["parentId"] == (None if parent == "root" else parent) and contents(target) == candidate.raw):
            for path in reversed(written):
                old = saved[path]
                if contents(path) != files[path]:
                    continue
                if old is None:
                    path.unlink()
                else:
                    atomic(path, old)
            raise
    verified = workspace.status(root, report["output"]["path"])
    require(verified["aligned"] and verified["sha256"] == digest, "登记后当前包已变化，请重新核对状态")
    return {**report, "project": verified, "changed": changed, "evidence": qa + "/pipeline.json",
            "runtime_status": "offline-smoke", "workbench_status": "audited" if audit else "host-unavailable",
            "observations": proof["observations"], "groups": audit["groups"] if audit else None}


def check_history(doc: dict, parent: str, sha: str, branch: str | None) -> None:
    base = workspace.current(doc)
    if not base or sha != base["sha256"]:
        require(not any(p["sha256"] == sha for v in doc["versions"] for p in v["packages"]),
                "历史已有同摘要，请先在工作台恢复对应版本并用 sync 同步")
        if base:
            require(not any(v["parentId"] == parent and v["branch"] == (branch or base["branch"])
                            for v in doc["versions"]), "基线已有后续版本，请明确 --branch")


def publish(root: Path, expected: str | None, limit: int | None, title: str | None,
            parent: str | None, branch: str | None, host: Path | None, offline: bool = False) -> dict:
    with iteration_lock(root):
        doc, manifest, target, actual = baseline(root, None, parent)
        kind = workspace.engine(root, doc)
        if kind == "cocos" and (root / "cocos-web.json").is_file():
            kind = "cocos-web"
        title = title if title is not None else ("首次构建" if actual == "root" else "更新试玩")
        require(title.strip() and len(title.encode("utf-16-le")) <= 240, "请填写 1 至 120 字的版本说明")
        if branch is not None:
            require(branch.strip() and len(branch.encode("utf-16-le")) <= 128, "分支须为 1 至 64 字")
        if kind == "cocos" and build.local_path(root, "settings/v2/packages/v2-local.json").is_file():
            from . import creator_delivery
            workspace.entry(root, expected)
            return creator_delivery.publish(root, doc, manifest, target, actual, title, branch, host, limit, offline)
        raise ValueError("需要标准 TS 工程")

"""Fetch and reproduce the locked Cocos HTML5 engine without a Creator install."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from urllib.request import HTTPRedirectHandler, build_opener
from zipfile import BadZipFile, ZipFile
import zlib

HERE = Path(__file__).resolve().parent
LOCK = json.loads((HERE / "cocos_runtime.lock.json").read_bytes())
LOCK_SHA = sha256(json.dumps(LOCK, sort_keys=True).encode()).hexdigest()
SOURCE = "https://codeload.github.com/cocos/cocos-engine/zip/" + LOCK["engineCommit"]
EXTERNAL = "https://raw.githubusercontent.com/cocos/cocos-engine-external/" + LOCK["external"] + "/emscripten/"
REGISTRY = "https://registry.npmjs.org/"
TOOLS = f"Node {LOCK['node']}、npm {LOCK['npm']}"


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError(f"引擎下载来源发生重定向 · {req.full_url}")


def _fetch(url: str, limit: int) -> bytes:
    opener = build_opener(_NoRedirect)
    for attempt in range(3):
        try:
            with opener.open(url, timeout=160) as response:
                data = response.read(limit + 1)
                if len(data) > limit:
                    raise ValueError(f"引擎下载超出大小限制 · {url}")
                expected = response.headers.get("Content-Length")
                if expected and expected.isdigit() and len(data) != int(expected):
                    raise OSError(f"下载中断，收到 {len(data)}/{expected} 字节")
                return data
        except (OSError, HTTPException) as exc:
            if attempt == 2:
                raise ValueError(f"无法下载引擎依赖 · {url} · {exc}") from exc
            time.sleep(2 ** attempt)
    raise AssertionError("unreachable")


def _extract(archive: Path, root: Path) -> None:
    # GitHub can change ZIP compression. Check the complete tree, including omitted files.
    skip = {"native", "templates", "tests", "docs", ".github", ".circleci", "ui.png",
            "platforms", ".idea", ".vscode"}
    with ZipFile(archive) as z:
        entries = z.infolist()
        if (z.comment != LOCK["engineCommit"].encode()
                or sum(i.file_size for i in entries) != LOCK["sourceBytes"]):
            raise ValueError("Cocos 引擎提交或源码大小不匹配")
        tree = sha256()
        for info in sorted(entries, key=lambda i: i.filename):
            if info.is_dir():
                continue
            name = info.filename.partition("/")[2]
            parts = name.split("/")
            if any(p in {"", ".", ".."} or ":" in p or "\\" in p for p in parts):
                raise ValueError(f"引擎源码归档路径非法 · {name}")
            tree.update(name.encode() + b"\0" + sha256(z.read(info)).digest())
        if tree.hexdigest() != LOCK["upstreamTree"]:
            raise ValueError("Cocos 引擎源码树 SHA-256 不匹配")
        for info in entries:
            parts = info.filename.split("/")[1:]
            if info.is_dir() or parts[0] in skip:
                continue
            if parts[0] == "editor" and (parts[1] not in ("exports", "src")
                                         or not parts[-1].endswith((".ts", ".js", ".json"))):
                continue
            target = root.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(z.read(info))


def _registry(root: Path) -> None:
    """Repoint retired mirror URLs without changing resolved versions or npm integrity."""
    path = root / "package-lock.json"
    lock = json.loads(path.read_bytes())
    mirror = "https://registry.npmmirror.com/"
    for key, package in lock["packages"].items():
        if not key:
            continue
        url = package.get("resolved", "")
        if url.startswith(mirror):
            tail = url[len(mirror):].partition("?")[0]
            if "/download/" in tail:
                name = tail.partition("/download/")[0]
                tail = f"{name}/-/{name.split('/')[-1]}-{package['version']}.tgz"
            package["resolved"] = url = REGISTRY + tail
        if not url.startswith(REGISTRY) or not package.get("integrity"):
            raise ValueError(f"引擎 npm 依赖缺少有效来源或完整性 · {key}")
    path.write_text(json.dumps(lock, indent=2), "utf-8")


def _adjust(root: Path) -> None:
    # Avoid a downlevel loop variable collision in the minified WebGL sampler binding.
    path = root / "cocos/rendering/custom/web-program-library.ts"
    text = path.read_text("utf-8")
    old = ("    for (let i = 0; i < target.samplerTextures.length; i++) {\n"
           "        const samplerTexture = target.samplerTextures[i];")
    new = ("    for (let samplerIndex = 0; samplerIndex < target.samplerTextures.length; samplerIndex++) {\n"
           "        const samplerTexture = target.samplerTextures[samplerIndex];")
    adjusted = text.replace(old, new).encode()
    if (sha256(text.encode()).hexdigest() != LOCK["beforeAdjustment"] or text.count(old) != 1
            or sha256(adjusted).hexdigest() != LOCK["afterAdjustment"]):
        raise ValueError("Cocos 采样器循环修正前后源码摘要不符")
    path.write_bytes(adjusted)


def _diagnostic(log: bytes) -> str:
    """Keep the error message even when a full Babel require stack trails it."""
    text = log.decode("utf-8", "replace").replace("\r\n", "\n").strip()
    if len(text) <= 3600:
        return text
    error = (re.search(r"(?im)^(?:npm (?:error|err!) |\w*error[: ])", text) or
             re.search(r"(?i)\b(?:\w*error\b|cannot find module|failed to|MODULE_NOT_FOUND)", text))
    start = max(0, error.start() - 320) if error else 0
    if start + 2600 >= len(text) - 900:
        return text[-3600:]
    return text[start:start + 2600] + "\n…\n" + text[-900:]


def _compile(stage: Path, out: Path) -> None:
    node = shutil.which("node")
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not node or not npm:
        raise ValueError(f"首次构建 Cocos 引擎需要 Node 和 npm，已验证 {TOOLS}")
    root = stage / "src"
    archive = stage / "upstream.zip"
    archive.write_bytes(_fetch(SOURCE, 110_000_000))
    try:
        _extract(archive, root)
    except (BadZipFile, zlib.error, RuntimeError, EOFError) as exc:
        raise ValueError(f"Cocos 引擎源码 ZIP 损坏 · {SOURCE}") from exc
    _registry(root)
    _adjust(root)

    def external(name: str) -> None:
        data = _fetch(EXTERNAL + name, 350_000)
        if sha256(data).hexdigest() != LOCK["externalFiles"][name]:
            raise ValueError(f"Cocos 外部依赖 SHA-256 不匹配 · {name}")
        path = root / "native/external/emscripten" / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(data)

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(external, LOCK["externalFiles"]))

    env = os.environ.copy()
    env.pop("NODE_PATH", None)
    env.pop("NODE_OPTIONS", None)
    commands = [
        (root, [npm, "ci", "--omit=dev", "--no-fund", "--no-audit", "--ignore-scripts",
                "--maxsockets=5", "--prefer-offline", "--registry=" + REGISTRY]),
        (root, [node, "scripts/build-debug-infos.js"]),
        (root, [node, "scripts/build-const.js"]),
        # ccbuild must run outside the engine's own dev-only babel.config.js.
        (stage, [node, str(HERE / "cocos_ccbuild.cjs"), str(root), str(out)]),
    ]
    out.mkdir()
    for cwd, cmd in commands:
        for attempt in range(3):
            try:
                run = subprocess.run(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                     timeout=900)
            except subprocess.TimeoutExpired as exc:
                raise ValueError(f"引擎构建超时 · {cmd[1]}") from exc
            if not run.returncode:
                break
            # npm's own fetch retries can still fail on interrupted tarball responses.
            if (cmd[0] == npm and attempt < 2 and re.search(
                    rb"\b(?:ECONNRESET|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|ESOCKETTIMEDOUT|EPIPE)\b", run.stdout)):
                time.sleep(2 ** (attempt + 1))
                continue
            detail = _diagnostic(run.stdout)
            raise ValueError(f"引擎构建失败 · {cmd[1]} · 已验证 {TOOLS}\n{detail}")
    notices = [(root / name).read_text("utf-8").strip() for name in LOCK["notices"]["sources"]]
    (out / "notices.txt").write_bytes(("\n\n".join(notices) + "\n").encode())


def _location(cache: Path | None) -> Path:
    default = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".cache") / "playable-v2" / "cocos"
    base = Path(cache or os.environ.get("V2_COCOS_CACHE") or default).expanduser().resolve()
    for parent in (base, *base.parents):
        if (parent == HERE or (parent == HERE.parent and (parent / "AGENTS.md").is_file())
                or (parent / "build.json").exists() or (parent / ".workbench").exists()
                or ((parent / "assets").is_dir() and (parent / "settings").is_dir())):
            raise ValueError("请将 V2_COCOS_CACHE 设在游戏工程和管线代码之外")
    target = base / f"web16-{LOCK['version']}-{LOCK_SHA[:16]}"
    if target.is_symlink() or target.resolve() != target:
        raise ValueError(f"引擎缓存根目录不可使用链接 · {target}")
    return target


def _validate(folder: Path) -> None:
    if not folder.is_dir() or folder.resolve() != folder:
        raise ValueError(f"缺少独立的引擎缓存目录 · {folder}")
    expected = {**LOCK["engine"]["files"], "notices.txt": LOCK["notices"]}
    files = set()
    for path in folder.rglob("*"):
        name = path.relative_to(folder).as_posix()
        if path.is_symlink() or path.resolve() != path:
            raise ValueError(f"引擎缓存中存在链接 · {name}")
        if path.is_dir() and name == "assets":
            continue
        spec = expected.get(name)
        if (not spec or not path.is_file() or path.stat().st_size != spec["bytes"]
                or sha256(path.read_bytes()).hexdigest() != spec["sha256"]):
            raise ValueError(f"引擎文件或摘要不匹配 · {name}")
        files.add(name)
    if files != expected.keys():
        raise ValueError(f"引擎文件缺失 · {sorted(expected.keys() - files)}")


def _obtain(cache: Path | None, offline: bool) -> tuple[Path, bool]:
    target = _location(cache)
    try:
        _validate(target)
        return target, True
    except ValueError as exc:
        if offline:
            raise ValueError(f"离线缓存不可用，请先联网预取引擎 · {exc}") from exc

    # Keep npm's deeply nested dependency tree out of potentially long cache paths.
    # Only the eight verified files cross volumes. Rename on the destination volume.
    with tempfile.TemporaryDirectory(prefix="cc-", ignore_cleanup_errors=True) as temp:
        stage = Path(temp).resolve()
        produced = stage / "out"
        _compile(stage, produced)
        try:
            _validate(produced)
        except ValueError as exc:
            raise ValueError(f"引擎构建结果与锁表不符，已验证 {TOOLS} · {exc}") from exc
        target.parent.mkdir(parents=True, exist_ok=True)
        return _publish(produced, target)


def _publish(produced: Path, target: Path) -> tuple[Path, bool]:
    with tempfile.TemporaryDirectory(prefix=".cc-", dir=target.parent, ignore_cleanup_errors=True) as temp:
        out = Path(temp) / "out"
        shutil.copytree(produced, out)
        _validate(out)
        if target.exists():
            try:
                _validate(target)
                return target, True
            except ValueError:
                # Keep damaged or unrecognised cache contents until the owner inspects them.
                target.rename(target.with_name(target.name + f".invalid-{time.time_ns()}"))
        try:
            out.rename(target)
        except OSError:
            # A concurrent build may have finished first.
            if not target.exists():
                raise
            _validate(target)
            return target, True
    _validate(target)
    return target, False


def ensure(cache: Path | None = None, *, offline: bool = False) -> Path:
    """Return exactly the seven locked runtime files and their notices, ready for inlining."""
    return _obtain(cache, offline)[0]


def describe(cache: Path | None = None, *, offline: bool = False) -> dict:
    """Prepare the runtime and report reproducibility metadata for the CLI."""
    target, hit = _obtain(cache, offline)
    return {"status": "ready", "cacheHit": hit, "path": str(target), "offline": offline,
            "version": LOCK["version"], "features": LOCK["engine"]["options"]["features"],
            "engineCommit": LOCK["engineCommit"], "source": SOURCE, "external": LOCK["external"],
            "externalSource": EXTERNAL, "ccbuild": LOCK["ccbuild"], "lockSha256": LOCK_SHA,
            "files": LOCK["engine"]["files"], "notices": LOCK["notices"]}

"""Type-check and bundle Creator TS using locked public npm archives, with no editor installation."""
from __future__ import annotations

import base64
from hashlib import sha512
from io import BytesIO
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile

from . import build, cocos_runtime, creator_graph, workspace

VERSION = "5.9.3"
TYPES = "3.8.8"
# dist.integrity from npm. Never execute npm lifecycle hooks, plugins, tsconfig extends, or project code.
PACKAGES = (
    ("typescript/-/typescript-5.9.3.tgz",
     "jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw=="),
    ("@cocos/creator-types/-/creator-types-3.8.8.tgz",
     "VAn8lWxUZ7LwPWwU/Lj7BOjsy0EoNFtjTqO7jz9bysYdjAJu7Jht/WKJbWYNHeZEC/omE7rTw98giuVRiTuELg=="),
)
COMPILER = Path(__file__).with_name("local_web") / "compile.cjs"


def _archive(cache: Path, url: str, integrity: str, offline: bool) -> bytes:
    target = build.local_path(cache, url.rsplit("/", 1)[-1])
    expected = base64.b64decode(integrity, validate=True)
    if target.is_file() and target.stat().st_size < 8_000_000:
        data = target.read_bytes()
        if sha512(data).digest() == expected:
            return data
    if offline:
        raise ValueError(f"本地 TS 依赖不存在或摘要不符，请联网准备 · {target.name}")
    data = cocos_runtime._fetch(cocos_runtime.REGISTRY + url, 8_000_000)
    if sha512(data).digest() != expected:
        raise ValueError(f"TS 依赖 SHA-512 不符 · {target.name}")
    cache.mkdir(parents=True, exist_ok=True)
    workspace.atomic(target, data)
    return data


def prepare(cache: Path, *, offline: bool = False) -> tuple[bytes, bytes]:
    folder = build.local_path(cache.expanduser().resolve(), "typescript-" + VERSION)
    ts, declarations = (_archive(folder, url, integrity, offline) for url, integrity in PACKAGES)
    return ts, declarations


def _unpack(archives: tuple[bytes, bytes], stage: Path) -> None:
    # Recreate the private compiler from the verified bytes on every run. Only compiler
    # code and declaration files are needed, and no archive links or package scripts.
    for package in archives:
        with tarfile.open(fileobj=BytesIO(package), mode="r:gz") as tgz:
            for member in tgz:
                if not (member.isfile() and re.fullmatch(
                        r"package/(?:lib/(?:typescript\.js|lib[.a-z0-9-]*\.d\.ts)|engine/cc\.d\.ts)", member.name)):
                    continue
                content = tgz.extractfile(member)
                if content is None:
                    raise ValueError(f"TS 依赖缺失 · {member.name}")
                with (stage / Path(member.name).name).open("xb") as output:
                    output.write(content.read())


def _sources(root: Path) -> list[dict]:
    assets = build.local_path(root, "assets")
    rows = []
    names: set[str] = set()
    for file in sorted(assets.rglob("*.ts")):
        name = file.relative_to(assets).as_posix()
        file = build.local_path(assets, name)
        if name.lower() in names or any(k in ("node_modules", ".git") for k in file.relative_to(assets).parts):
            raise ValueError(f"TS 脚本路径或大小写冲突 · {name}")
        names.add(name.lower())
        row = {"name": name, "code": file.read_text("utf-8-sig")}
        if not name.endswith(".d.ts"):
            meta = build.local_path(assets, name + ".meta")
            if workspace.read_json(meta).get("importer") != "typescript":
                raise ValueError(f"无效的 TypeScript meta · {name}")
            row["id"] = creator_graph.script(meta)
        rows.append(row)
    if not rows:
        raise ValueError("assets 中没有 TypeScript 脚本")
    return rows


def compile_ts(root: Path, cache: Path, *, offline: bool = False) -> str:
    """Return classic static JS. At runtime installProjectScripts(cc) yields the UUID-to-constructor map."""
    node = shutil.which("node")
    if not node:
        raise ValueError("本地 TypeScript 编译需要 Node.js")
    root = root.resolve(strict=True)
    cache = cache.expanduser().resolve()
    if cache.is_relative_to(root):
        raise ValueError("TS 依赖缓存必须位于工程外")
    rows = _sources(root)
    config = build.local_path(root, "tsconfig.json")
    payload = dict(rows=rows, config=config.read_text("utf-8-sig") if config.is_file() else "{}")
    archives = prepare(cache, offline=offline)
    env = os.environ.copy()
    for key in ("NODE_OPTIONS", "NODE_PATH"):
        env.pop(key, None)
    with tempfile.TemporaryDirectory(prefix="v2-ts-") as tmp:
        stage = Path(tmp).resolve()
        _unpack(archives, stage)
        try:
            result = subprocess.run([node, str(COMPILER), str(stage)], cwd=stage, env=env, timeout=120,
                                    input=json.dumps(payload, ensure_ascii=False).encode(), capture_output=True,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired as exc:
            raise ValueError("TypeScript 编译超时") from exc
    if result.returncode or not result.stdout:
        raise ValueError("TypeScript 编译失败 · " + result.stderr.decode("utf8", errors="replace").strip()[:2800])
    return result.stdout.decode("utf8")

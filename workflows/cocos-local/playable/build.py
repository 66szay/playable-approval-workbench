"""Validate and publish local Cocos build inputs and outputs."""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from typing import Any, NotRequired, TypedDict



class Input(TypedDict):
    path: str
    sha256: str


class Output(Input):
    bytes: int


class Report(TypedDict):
    nativeDelivery: NotRequired[dict]
    schema_version: int
    inputs: list[Input]
    assets: list[dict]
    output: Output
    audit: dict


@dataclass(frozen=True)
class Candidate:
    target: Path
    raw: bytes
    report: Report

    @property
    def receipt(self) -> Path:
        return self.target.with_name("build-manifest.json")


def unique_fields(pairs: list[tuple[str, Any]]) -> dict:
    obj: dict = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"BUILD_INPUTS: duplicate key {key}")
        obj[key] = value
    return obj


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def safe_json(value: Any) -> str:
    return (json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            .replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))


def local_path(root: Path, value: str) -> Path:
    if not isinstance(value, str) or not value or PureWindowsPath(value).anchor or ":" in value:
        raise ValueError(f"BUILD_PATH: expected project-relative path: {value!r}")
    name = Path(value.replace("\\", "/"))
    if not name.parts or ".." in name.parts or any(part.endswith((" ", ".")) for part in name.parts):
        raise ValueError(f"BUILD_PATH: ambiguous path or escapes project root: {value}")
    path = root
    for part in name.parts:
        path /= part
        if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
            raise ValueError(f"BUILD_PATH: symlinks and junctions are not supported: {value}")
    path = path.resolve()
    if not path.is_relative_to(root):
        raise ValueError(f"BUILD_PATH: path escapes project root: {value}")
    return path


def project_root(project: Path | str) -> Path:
    path = Path(project).resolve(strict=True)
    return path.parent if path.name == "playable.build.json" and path.is_file() else path


def build(project: Path | str, output: str | None = None, max_bytes: int | None = None, *,
          title: str | None = None, parent: str | None = None, branch: str | None = None,
          host: Path | None = None, offline: bool = False) -> dict:
    from .iteration import publish

    return publish(project_root(project), output, max_bytes, title, parent, branch, host, offline)


def verify(project: Path | str, output: str | None = None, max_bytes: int | None = None,
           require_approval: bool = False) -> dict:
    from . import workspace
    from .iteration import verify_cocos

    root = project_root(project)
    version = workspace.status(root, output)
    workspace.require(not version["extraPreviews"], f"工作台还可能扫描到其他预览，请核对来源 · {version['extraPreviews']}")
    workspace.require(version["engine"] == "cocos" and build_profile(root), "需要标准 TS 工程")
    if require_approval:
        raise ValueError("请使用 cocos --require-records 核对正式记录")
    return verify_cocos(root, version, max_bytes)


def build_profile(root: Path) -> bool:
    return local_path(root, "settings/v2/packages/v2-local.json").is_file()

"""Portable build-input identity for Cocos review and release records (Python stdlib)."""
from __future__ import annotations

import fnmatch
import hashlib
import json
from pathlib import Path, PurePosixPath

DEFAULT_POLICY_PATH = Path(__file__).with_name("source-policy.json")


def read_policy(path: Path | None = None) -> dict:
    return validate_policy(json.loads((path or DEFAULT_POLICY_PATH).read_text(encoding="utf-8-sig")))


def validate_policy(policy: dict) -> dict:
    if not isinstance(policy, dict):
        raise TypeError("Cocos source policy must be a JSON object")
    for key in ("directories", "files", "root_file_patterns"):
        if not isinstance(policy.get(key), list) or not all(isinstance(v, str) and v for v in policy[key]):
            raise ValueError(f"Policy {key} must be an array of nonempty relative paths/patterns")
    for entry in policy["directories"] + policy["files"]:
        p = PurePosixPath(entry.replace("\\", "/"))
        if p.is_absolute() or ".." in p.parts or ":" in entry or not p.parts or str(p) == ".":
            raise ValueError(f"Policy path must stay inside project and cannot be its root: {entry}")
    if any("/" in p or "\\" in p or ":" in p or p == ".." for p in policy["root_file_patterns"]):
        raise ValueError("root_file_patterns must match root filenames only")
    excluded = policy.get("exclude_directory_names", [])
    if not isinstance(excluded, list) or not all(isinstance(v, str) and v and "/" not in v and "\\" not in v for v in excluded):
        raise ValueError("exclude_directory_names must contain directory basenames")
    return policy


def _is_link(path: Path) -> bool:
    return path.is_symlink() or bool(getattr(path, "is_junction", lambda: False)())


def source_files(project: Path, policy: dict | None = None) -> set[str]:
    project = project.resolve()
    if not project.is_dir():
        raise ValueError(f"Project directory does not exist: {project}")
    policy = policy or project_policy(project)
    excluded = set(policy.get("exclude_directory_names", []))
    result: set[str] = set()

    def scan(file: Path):
        # Check every ancestor too: a listed tools/build.py may sit behind a link.
        for part in (file, *file.parents):
            if part == project:
                break
            if _is_link(part):
                raise ValueError(f"Source input must not be a symbolic link/junction: {part}")
        if not file.resolve().is_relative_to(project):
            raise ValueError(f"Source input escapes project: {file}")
        if not file.exists():
            return
        if file.is_dir():
            if file.name in excluded:
                return
            for child in file.iterdir():
                scan(child)
        elif file.is_file():
            result.add(file.relative_to(project).as_posix())

    for relative in policy["directories"] + policy["files"]:
        scan(project / relative)
    for file in project.iterdir():
        if any(fnmatch.fnmatchcase(file.name, pattern) for pattern in policy["root_file_patterns"]):
            scan(file)
    return result


def source_hashes(project: Path, policy: dict | None = None) -> dict[str, str]:
    return {name: hashlib.sha256((project / name).read_bytes()).hexdigest()
            for name in sorted(source_files(project, policy))}


def input_fingerprint(hashes: dict[str, str]) -> str:
    lines = "\n".join(f"{name}:{hashes[name]}" for name in sorted(hashes))
    return hashlib.sha256(lines.encode("utf-8")).hexdigest()


def project_policy(project: Path) -> dict:
    return read_policy()


def fingerprint(project: Path, policy: dict | None = None) -> dict:
    project = project.resolve()
    policy = policy or project_policy(project)
    hashes = source_hashes(project, policy)
    if not hashes:
        raise ValueError("No build input matched the policy; refusing an empty identity")
    return {"schemaVersion": 1, "project": str(project), "scope": {"sourcePolicy": policy},
            "currentSourceHashes": hashes, "inputFingerprint": input_fingerprint(hashes),
            "fingerprintMethod": "SHA-256 of Unicode-codepoint-sorted project-relative UTF-8 path:SHA-256 lines joined by LF without trailing LF; original file bytes",
            "limitations": ["Coverage is explicit; add build hooks and indirect local inputs to the policy.",
                            "Fingerprint identity does not prove review, build, behavior or asset authorization."]}

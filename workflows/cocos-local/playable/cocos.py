"""Mechanical Cocos project gate; it does not grant engineering or motion approval.

Source identity additionally hashes the explicit shared build-input policy, but
does not scan generated engine output for forbidden business APIs. Run with
--require-records for source/review/release identity and workflow record checks.
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any, TypedDict

from .audit_html import audit
from .fingerprint import input_fingerprint, source_files


class Finding(TypedDict):
    code: str
    id: str
    severity: str
    path: str
    locator: str
    message: str


RECORDS = (
    "design/reference-analysis.json", "design/pm-plan.json",
    "reviews/engineering-review-round-1.json", "reviews/remediation.json",
    "reviews/engineering-review-round-2.json", "evidence/release/release-report.json",
)
ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
# Creator 3.8.x cocos/scene-graph/prefab/prefab-info.ts registers this exact name.
BUILTIN_UNPREFIXED_TYPES = {"CCPropertyOverrideInfo"}
TOKEN = re.compile(r"(?P<comment>//[^\n]*|/\*[\s\S]*?\*/)|(?P<string>'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|`(?:\\.|[^`\\])*`)|(?P<identifier>[A-Za-z_$][\w$]*)|(?P<other>[^\s])")


def uuid_key(value: str) -> str:
    """Normalize Creator's 22/23-character UUIDs, preserving subasset suffixes."""
    base, separator, suffix = value.partition("@")
    if len(base) in (22, 23):
        count = 2 if len(base) == 22 else 5
        try:
            result = base[:count]
            if not re.fullmatch(r"[0-9a-fA-F]+", result):
                return value
            for i in range(count, len(base), 2):
                result += f"{(ALPHABET.index(base[i]) << 6) | ALPHABET.index(base[i + 1]):03x}"
            base = result
        except (ValueError, IndexError):
            return value
    if re.fullmatch(r"[0-9a-fA-F]{32}", base.replace("-", "")):
        base = base.replace("-", "").lower()
    return base + (separator + suffix if separator else "")


def walk(value: Any, location: str = "$"):
    yield location, value
    if isinstance(value, dict):
        for key, child in value.items():
            yield from walk(child, f"{location}.{key}")
    elif isinstance(value, list):
        for i, child in enumerate(value):
            yield from walk(child, f"{location}[{i}]")


class Gate:
    def __init__(self, project: Path, require_records: bool = False, builtin_meta_root: Path | None = None):
        self.project = project.resolve()
        self.require_records = require_records
        self.builtin_meta_root = builtin_meta_root
        self.findings: list[Finding] = []
        self.assets: dict[str, Path] = {}
        self.builtin_uuids: set[str] = set()
        self.documents: dict[Path, list] = {}
        self.asset_edges: dict[Path, set[Path]] = {}
        self.scenes: list[Path] = []
        self.prefabs: list[Path] = []
        self.inspected: set[Path] = set()
        self.html: dict | None = None

    def relative(self, path: Path) -> str:
        try:
            return path.relative_to(self.project).as_posix()
        except ValueError:
            return path.as_posix()

    def issue(self, code: str, path: Path, locator: str, message: str, severity: str = "error"):
        self.findings.append({"id": f"{code}-{len(self.findings) + 1:03d}", "code": code,
                              "severity": severity, "path": self.relative(path),
                              "locator": locator, "message": message})

    def read_json(self, path: Path):
        self.inspected.add(path)
        try:
            return json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as exc:
            self.issue("INVALID_JSON", path, "$", str(exc))
            return None

    def index_meta(self, root: Path, builtin: bool = False):
        for meta in sorted(root.rglob("*.meta")):
            data = self.read_json(meta)
            asset = Path(str(meta)[:-5])
            if not builtin and (not isinstance(data, dict) or not isinstance(data.get("uuid"), str) or not data["uuid"].strip()):
                self.issue("META_SCHEMA", meta, "$.uuid", "Missing source UUID.")
            if not builtin and not asset.exists():
                self.issue("ORPHAN_META", meta, "$", "Metadata has no source asset or directory.")
            for locator, item in walk(data):
                if not isinstance(item, dict):
                    continue
                if not builtin and item.get("isBundle") is True:
                    self.issue("PROJECT_BUNDLE", meta, locator + ".isBundle", "Project resource bundles are forbidden.")
                value = item.get("uuid")
                if isinstance(value, str) and value:
                    key = uuid_key(value)
                    previous = self.assets.get(key)
                    if previous and previous != asset:
                        self.issue("DUPLICATE_UUID", meta, locator + ".uuid", f"UUID is also owned by {self.relative(previous)}.")
                    self.assets[key] = asset
                    if builtin:
                        self.builtin_uuids.add(key)

    def scan_scripts(self, root: Path):
        for path in sorted(root.rglob("*")):
            if not path.is_file() or path.suffix.lower() not in (".ts", ".js", ".mjs", ".cjs"):
                continue
            self.inspected.add(path)
            tokens = [(m.lastgroup, m.group(), m.start()) for m in TOKEN.finditer(path.read_text(encoding="utf-8-sig")) if m.lastgroup != "comment"]
            values = [text[1:-1] if kind == "string" else text for kind, text, _ in tokens]
            aliases = {"resources", "assetManager", "loader"}
            for i in range(len(values) - 2):
                if values[i] in aliases and values[i + 1] == "as":
                    aliases.add(values[i + 2])
            for _ in range(3):
                for i in range(len(values) - 2):
                    if values[i + 1] == "=" and values[i + 2] in aliases:
                        aliases.add(values[i])
            for i, value in enumerate(values):
                if tokens[i][0] == "string" and not (i > 0 and values[i - 1] == "["):
                    continue
                # Handle TS generics and optional calls in addition to ordinary property access.
                bracket = i > 0 and values[i - 1] == "["
                j = i + (2 if bracket and values[i + 1:i + 2] == ["]"] else 1)
                if values[j:j + 2] == ["?", "."]:
                    j += 2
                if values[j:j + 1] == ["<"]:
                    depth = 1
                    for end in range(j + 1, min(len(values), j + 80)):
                        depth += (values[end] == "<") - (values[end] == ">")
                        if depth == 0:
                            j = end + 1
                            break
                is_call = values[j:j + 1] == ["("]
                k = i - 2
                if bracket and k > 0 and values[k - 1:k + 1] == ["?", "."]:
                    k -= 2
                elif k >= 0 and values[k] == "?":
                    k -= 1
                receiver = values[k] if k >= 0 and values[i - 1] in (".", "[") else ""
                forbidden = value in {"loadBundle", "getBundle", "loadAny", "loadRemote"} and bool(receiver)
                forbidden |= value in {"load", "loadDir", "preload", "preloadDir"} and (receiver in aliases or "bundle" in receiver.lower())
                if is_call and forbidden:
                    self.issue("DYNAMIC_ASSET_LOAD", path, f"offset:{tokens[i][2]}", f"Business resource loader call {receiver}.{value} is forbidden; bind serialized assets.")
                if value == "fetch" and is_call and j + 1 < len(values):
                    arg = values[j + 1]
                    if tokens[j + 1][0] == "string" and re.search(r"\.(?:png|jpe?g|webp|gif|mp3|wav|ogg|json|bin|gltf|glb|fbx|prefab|effect)(?:[?#]|$)", arg, re.IGNORECASE):
                        self.issue("DYNAMIC_ASSET_LOAD", path, f"offset:{tokens[i][2]}", "fetch loads an asset path instead of a serialized reference.")
                    else:
                        self.issue("NETWORK_REVIEW", path, f"offset:{tokens[i][2]}", "Network call needs manual classification; lexical inspection cannot prove its payload is not a game asset.", "warning")
                if value == "XMLHttpRequest" and is_call:
                    self.issue("NETWORK_REVIEW", path, f"offset:{tokens[i][2]}", "XHR requires manual review for asset loading bypass.", "warning")

    @staticmethod
    def ref_index(value: Any, count: int) -> int | None:
        index = value.get("__id__") if isinstance(value, dict) else None
        return index if type(index) is int and 0 <= index < count else None

    def inspect_document(self, path: Path):
        data = self.read_json(path)
        if not isinstance(data, list) or not data or not all(isinstance(x, dict) for x in data):
            self.issue("SERIALIZED_ROOT", path, "$", "Expected a nonempty Cocos serialized object array.")
            return
        self.documents[path] = data
        edges: dict[int, set[int]] = {i: set() for i in range(len(data))}
        object_dependencies: dict[int, set[Path]] = {i: set() for i in range(len(data))}
        for i, obj in enumerate(data):
            for locator, item in walk(obj, f"$[{i}]"):
                if not isinstance(item, dict):
                    continue
                if "__id__" in item:
                    target = self.ref_index(item, len(data))
                    if target is None:
                        self.issue("ID_OUT_OF_RANGE", path, locator, f"Invalid object reference {item['__id__']!r} for {len(data)} objects.")
                    else:
                        edges[i].add(target)
                asset_id = item.get("__uuid__")
                if isinstance(asset_id, str):
                    target_asset = self.assets.get(uuid_key(asset_id))
                    if target_asset is None or (not target_asset.exists() and uuid_key(asset_id) not in self.builtin_uuids):
                        self.issue("DANGLING_UUID", path, locator, f"Asset UUID {asset_id!r} has no indexed source or subasset metadata.")
                    else:
                        object_dependencies[i].add(target_asset)
                component_type = item.get("__type__")
                if isinstance(component_type, str) and component_type and component_type not in BUILTIN_UNPREFIXED_TYPES and not component_type.startswith(("cc.", "sp.", "dragonBones.")):
                    target_script = self.assets.get(uuid_key(component_type))
                    if target_script is None or target_script.suffix not in (".ts", ".js"):
                        self.issue("DANGLING_COMPONENT", path, locator + ".__type__", f"Custom type {component_type!r} does not resolve to a project script.")
                    else:
                        object_dependencies[i].add(target_script)
        reachable_objects: set[int] = set()
        object_queue = [0]
        while object_queue:
            current = object_queue.pop()
            if current not in reachable_objects:
                reachable_objects.add(current)
                object_queue.extend(edges[current] - reachable_objects)
        dependencies = set().union(*(object_dependencies[i] for i in reachable_objects))
        self.asset_edges[path] = dependencies
        expected_type = "cc.SceneAsset" if path.suffix == ".scene" else "cc.Prefab"
        if data[0].get("__type__") != expected_type:
            self.issue("ASSET_TYPE", path, "$[0].__type__", f"Expected {expected_type}.")
        field = "scene" if path.suffix == ".scene" else "data"
        root = self.ref_index(data[0].get(field), len(data))
        root_type = "cc.Scene" if path.suffix == ".scene" else "cc.Node"
        if root is None or data[root].get("__type__") != root_type:
            self.issue("MISSING_NODE_ROOT", path, f"$[0].{field}", "Asset root does not reference a scene/node.")
            return
        nodes: set[int] = set()
        active: set[int] = set()
        pending = [(root, True)]
        while pending:
            i, enabled = pending.pop()
            if i in nodes:
                self.issue("NODE_CYCLE", path, f"$[{i}]", "Node is reachable twice in the child tree.")
                continue
            nodes.add(i)
            obj = data[i]
            enabled = enabled and obj.get("_active", True) is not False
            if enabled:
                active.add(i)
            children = obj.get("_children", [])
            components = obj.get("_components", [])
            if not isinstance(children, list) or not isinstance(components, list):
                self.issue("NODE_LIST_SCHEMA", path, f"$[{i}]", "Node children and components must be arrays.")
                continue
            for child in children:
                index = self.ref_index(child, len(data))
                if index is None:
                    self.issue("CHILD_TYPE", path, f"$[{i}]._children", "Expected child object reference.")
                    continue
                if data[index].get("__type__") != "cc.Node":
                    self.issue("CHILD_TYPE", path, f"$[{i}]._children", "Child reference does not target cc.Node.")
                    continue
                if self.ref_index(data[index].get("_parent"), len(data)) != i:
                    self.issue("PARENT_MISMATCH", path, f"$[{index}]._parent", "Child and parent references disagree.")
                pending.append((index, enabled))
            for ref in components:
                index = self.ref_index(ref, len(data))
                if index is None or self.ref_index(data[index].get("node"), len(data)) != i:
                    self.issue("COMPONENT_OWNER", path, f"$[{index}].node", "Component and node references disagree.")
        for i, obj in enumerate(data):
            if obj.get("__type__") == "cc.Node" and i not in nodes:
                self.issue("ORPHAN_NODE", path, f"$[{i}]", "Saved node is not reachable from the asset's child tree.")
            if "node" in obj and i not in reachable_objects:
                self.issue("ORPHAN_COMPONENT", path, f"$[{i}]", "Component is not reachable from the serialized asset root.")
        useful_nodes = []
        for i in active:
            obj = data[i]
            components = obj.get("_components", [])
            if not isinstance(components, list):
                continue
            attached = [data[n] for ref in components if (n := self.ref_index(ref, len(data))) is not None]
            types = [c["__type__"] for c in attached if isinstance(c.get("__type__"), str) and c.get("_enabled", True) is True]
            infrastructure = any(t in ("cc.Canvas", "cc.Camera") for t in types)
            useful = any(t in ("cc.Sprite", "cc.MeshRenderer", "cc.SkinnedMeshRenderer", "cc.Label") or uuid_key(t) in self.assets for t in types)
            # A particle effect can be a standalone prefab, but cannot establish a level by itself.
            if path.suffix == ".prefab" and not useful:
                useful = any(
                    c.get("__type__") in ("cc.ParticleSystem", "cc.ParticleSystem2D")
                    and c.get("_enabled", True) is True
                    and self.ref_index(c.get("node"), len(data)) == i
                    for c in attached
                )
            if i != root and not infrastructure and useful:
                useful_nodes.append(i)
            if path.suffix == ".prefab" and i == root and useful:
                useful_nodes.append(i)
        if not useful_nodes:
            self.issue("EMPTY_LEVEL" if path.suffix == ".scene" else "EMPTY_PREFAB", path, "$", "No active saved gameplay/display node beyond scene/canvas/camera infrastructure.")
        if path.suffix == ".prefab" and not any(p != path for p in dependencies):
            self.issue("PREFAB_NO_DEPENDENCY", path, "$", "Prefab has no serialized script/asset dependency; manually inspect this built-in-only game unit.", "warning")

    def inspect_evidence(self, record: dict, path: Path):
        evidence = record.get("evidence")
        if not isinstance(evidence, list) or not evidence:
            self.issue("RECORD_EVIDENCE", path, "$.evidence", "A record requires nonempty evidence, not only a status or heading.")
            return
        for i, item in enumerate(evidence):
            if not isinstance(item, dict) or not isinstance(item.get("path"), str) or not item["path"] or not item.get("proves"):
                self.issue("RECORD_EVIDENCE", path, f"$.evidence[{i}]", "Evidence needs a path and a concrete proves statement.")
                continue
            evidence_path = self.project / item["path"]
            if not evidence_path.resolve().is_relative_to(self.project) or not evidence_path.is_file():
                self.issue("MISSING_EVIDENCE", path, f"$.evidence[{i}].path", f"Evidence file does not exist: {item['path']}")
                continue
            if evidence_path.stat().st_size == 0:
                self.issue("EMPTY_EVIDENCE", path, f"$.evidence[{i}].path", "A zero-byte placeholder cannot substantiate a workflow conclusion.")
            digest = item.get("sha256OrRevision", "")
            if re.fullmatch(r"[0-9a-fA-F]{64}", str(digest)) and hashlib.sha256(evidence_path.read_bytes()).hexdigest() != digest.lower():
                self.issue("STALE_EVIDENCE", path, f"$.evidence[{i}]", "Evidence SHA-256 does not match the current file.")

    def independent_review_recorded(self, record: dict, path: Path) -> bool:
        if isinstance(record.get("reviewer"), str) and record["reviewer"].strip() and record.get("independentFromImplementation") is True:
            return True
        covered: set[str] = set()
        supplements = record.get("supplementaryReviews", [])
        if not isinstance(supplements, list):
            return False
        for link in supplements:
            if not isinstance(link, dict) or not isinstance(link.get("path"), str):
                continue
            source = self.project / link["path"]
            if not source.resolve().is_relative_to(self.project) or not source.is_file():
                continue
            supplement = self.read_json(source)
            if not isinstance(supplement, dict) or not supplement.get("reviewer") or supplement.get("independentFromImplementation") is not True:
                continue
            if supplement.get("reviewer") != link.get("reviewer") or not supplement.get("scope") or supplement.get("status") not in ("completed", "complete", "passed", "approved"):
                continue
            prior_errors = len(self.findings)
            self.inspect_evidence(supplement, source)
            if len(self.findings) != prior_errors:
                continue
            scopes = link.get("scopes", [])
            if isinstance(scopes, list) and isinstance(supplement["scope"], dict):
                covered.update(scope for scope in scopes if isinstance(scope, str) and supplement["scope"].get(scope))
        scope = record.get("scope", {})
        required = scope.get("requiredIndependentScopes", []) if isinstance(scope, dict) else []
        return bool(covered) and isinstance(required, list) and bool(required) and all(isinstance(k, str) and k in covered for k in required)

    def inspect_current_source(self, data: dict, path: Path) -> None:
        scope = data["scope"] if isinstance(data.get("scope"), dict) else {}
        hashes = scope.get("currentSourceHashes")
        if hashes is None and not self.require_records:
            return
        if not isinstance(hashes, dict) or not hashes:
            self.issue("SOURCE_IDENTITY_MISSING", path, "$.scope.currentSourceHashes", "Current review/release needs the nonempty shared build-input hash map.")
            return
        expected = source_files(self.project)
        if set(hashes) != expected:
            self.issue("SOURCE_COVERAGE_MISMATCH", path, "$.scope.currentSourceHashes", f"Build-input coverage differs: missing={sorted(expected - set(hashes))[:8]}, unexpected={sorted(set(hashes) - expected)[:8]}.")
        for relative, digest in hashes.items():
            if not isinstance(relative, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", str(digest)):
                self.issue("SOURCE_IDENTITY_SCHEMA", path, "$.scope.currentSourceHashes", "Source identity requires relative paths mapped to full SHA-256 digests.")
                continue
            source = (self.project / relative).resolve()
            if not source.is_relative_to(self.project) or not source.is_file() or (self.project / relative).is_symlink():
                self.issue("SOURCE_INPUT_MISSING", path, f"$.scope.currentSourceHashes.{relative}", "Source input is absent, outside project, or a symlink.")
            elif hashlib.sha256(source.read_bytes()).hexdigest() != digest.lower():
                self.issue("SOURCE_CHANGED_AFTER_REVIEW", path, f"$.scope.currentSourceHashes.{relative}", "Current build-input bytes differ from the recorded review/release input.")
        if all(isinstance(key, str) and isinstance(value, str) for key, value in hashes.items()) and scope.get("inputFingerprint") != input_fingerprint(hashes):
            self.issue("INPUT_FINGERPRINT_MISMATCH", path, "$.scope.inputFingerprint", "Aggregate fingerprint does not match the shared sorted source hash-map method.")
        if path == self.project / RECORDS[5]:
            output_path, output_sha = scope.get("outputPath"), scope.get("outputSha256")
            if not isinstance(output_path, str) or not isinstance(output_sha, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", output_sha):
                self.issue("OUTPUT_IDENTITY_MISSING", path, "$.scope", "Release record needs outputPath and full outputSha256.")
            else:
                output = (self.project / output_path).resolve()
                if not output.is_relative_to(self.project) or not output.is_file() or hashlib.sha256(output.read_bytes()).hexdigest() != output_sha.lower():
                    self.issue("OUTPUT_CHANGED_AFTER_VALIDATION", path, "$.scope.outputSha256", "Current release artifact is absent or differs from the validated output hash.")

                elif self.require_records:
                    if (self.project / ".workbench/project.json").is_file():
                        from .workspace import status
                        state = status(self.project)
                        if (not state["aligned"] or state["extraPreviews"] or
                                state["entry"] != output.relative_to(self.project).as_posix()):
                            self.issue("OUTPUT_CHANGED_AFTER_VALIDATION", path, "$.scope.outputPath",
                                       "Release must match the single current workbench preview.")
                    self.html = audit(output)
                    for code in self.html["codes"]:
                        self.issue(code, output, "$", f"Static HTML check failed: {code}")

    def inspect_records(self):
        records: dict[str, dict] = {}
        for name in RECORDS:
            path = self.project / name
            if not path.resolve().is_relative_to(self.project) or not path.exists():
                if self.require_records:
                    self.issue("MISSING_RECORD", path, "$", "Required six-stage record is absent.")
                continue
            data = self.read_json(path)
            if not isinstance(data, dict):
                self.issue("RECORD_SCHEMA", path, "$", "Record must be an object.")
                continue
            records[name] = data
            if not all(key in data for key in ("schemaVersion", "project", "scope", "status", "evidence")) or not data.get("project") or not data.get("scope"):
                self.issue("RECORD_SCHEMA", path, "$", "Common record identity/scope/status/evidence fields are incomplete.")
            self.inspect_evidence(data, path)
            if name in (RECORDS[4], RECORDS[5]):
                self.inspect_current_source(data, path)
            if "engineering-review" in name:
                if not self.independent_review_recorded(data, path):
                    self.issue("REVIEW_IDENTITY", path, "$", "Independent reviewer identity, or an evidenced independent supplement covering explicitly required scopes, is missing.")
                findings = data.get("findings", [])
                if not isinstance(findings, list):
                    self.issue("FINDING_SCHEMA", path, "$.findings", "Findings must be an array.")
                    findings = []
                seen = set()
                for i, issue in enumerate(findings):
                    if not isinstance(issue, dict) or not all(k in issue for k in ("id", "severity", "evidence", "fix", "verification", "state")):
                        self.issue("FINDING_SCHEMA", path, f"$.findings[{i}]", "Issue requires id/severity/evidence/fix/verification/state.")
                    elif not isinstance(issue["id"], str) or not issue["id"].strip() or issue["id"] in seen:
                        self.issue("FINDING_SCHEMA", path, f"$.findings[{i}].id", "Missing or duplicate finding id.")
                    else:
                        seen.add(issue["id"])
                if not data.get("checks") and not data.get("closedFindingIds") and not data.get("findings"):
                    self.issue("EMPTY_REVIEW", path, "$", "An empty issue list is not evidence of a performed review.")
            if name.endswith("pm-plan.json") and any(not data.get(k) for k in ("sceneTree", "prefabs", "scripts", "serializedBindings", "editableParameters", "verificationPlan")):
                self.issue("INCOMPLETE_PM", path, "$", "PM plan must contain node/prefab/script/binding/editable/verification content.")
            if name.endswith("reference-analysis.json"):
                categories = ("assets", "gameplay", "transitions", "motion", "audio", "activeScripts", "levelConfiguration", "runtimeOverrides")
                if not isinstance(data.get("coverage"), dict) or any(not data["coverage"].get(k) for k in categories):
                    self.issue("INCOMPLETE_REFERENCE", path, "$.coverage", "All eight reference categories need explicit entries or justified non-applicability.")
            incomplete = data.get("status") not in ("passed", "approved", "complete", "completed")
            # A completed first review may truthfully retain its failed outcome.
            # Release readiness is determined by evidenced remediation and round 2,
            # never by rewriting the historical round-1 verdict to 'passed'.
            if name == RECORDS[2] and data.get("status") == "failed":
                incomplete = False
            if self.require_records and incomplete:
                self.issue("RECORD_NOT_READY", path, "$.status", "Record remains incomplete for a release record check.")
        if not self.require_records:
            return
        first = records.get(RECORDS[2], {})
        remediation = records.get(RECORDS[3], {})
        second = records.get(RECORDS[4], {})
        release = records.get(RECORDS[5], {})
        second_scope = second["scope"] if isinstance(second.get("scope"), dict) else {}
        release_scope = release["scope"] if isinstance(release.get("scope"), dict) else {}
        if second_scope.get("currentSourceHashes") and release_scope.get("currentSourceHashes") and second_scope["currentSourceHashes"] != release_scope["currentSourceHashes"]:
            self.issue("REVIEW_RELEASE_SOURCE_MISMATCH", self.project / RECORDS[5], "$.scope.currentSourceHashes", "Release and independent second review refer to different build inputs.")
        first_findings = first.get("findings", [])
        resolutions = remediation.get("resolutions", [])
        closed = second.get("closedFindingIds", [])
        if not isinstance(resolutions, list) or not isinstance(closed, list):
            self.issue("REMEDIATION_SCHEMA", self.project / RECORDS[3], "$", "Resolutions and closed finding IDs must be arrays.")
            return
        fixes = {item.get("id"): item for item in resolutions if isinstance(item, dict) and isinstance(item.get("id"), str)}
        if len(fixes) != len(resolutions) or not all(isinstance(key, str) for key in closed):
            self.issue("REMEDIATION_SCHEMA", self.project / RECORDS[3], "$", "Missing or duplicate resolution ID or invalid closure ID.")
        if isinstance(first_findings, list):
            for item in first_findings:
                if not isinstance(item, dict) or item.get("severity") not in ("blocking", "critical", "error"):
                    continue
                identifier = item.get("id")
                fix = fixes.get(identifier, {}) if isinstance(identifier, str) else {}
                if not fix.get("fix") or not fix.get("verification") or identifier not in closed:
                    self.issue("UNCLOSED_BLOCKER", self.project / RECORDS[4], "$.closedFindingIds", f"Blocking issue {identifier!r} lacks evidenced remediation and independent closure.")
        second_findings = second.get("findings", [])
        if isinstance(second_findings, list) and any(isinstance(item, dict) and item.get("severity") in ("blocking", "critical", "error") and item.get("state") not in ("closed", "verified") for item in second_findings):
            self.issue("UNCLOSED_BLOCKER", self.project / RECORDS[4], "$.findings", "Second review still contains an open blocking issue.")
        if second and (second.get("status") not in ("passed", "approved", "complete", "completed") or second.get("remainingFindingIds")):
            self.issue("REVIEW_NOT_RELEASE_READY", self.project / RECORDS[4], "$", "Second review has not explicitly completed with no remaining issue IDs.")

    def run(self, *, inputs_only: bool = False) -> dict:
        if inputs_only and self.require_records:
            raise ValueError("正式记录核验不能跳过已有审阅")
        assets = self.project / "assets"
        if not assets.is_dir():
            self.issue("MISSING_ASSETS", assets, "$", "Project assets directory is absent.")
        else:
            source_files(self.project)  # Reject junctions/links before reading assets.
            for path in sorted(assets.rglob("*")):
                if path.is_file() and not path.name.startswith(".") and path.suffix.lower() != ".meta" and not Path(str(path) + ".meta").is_file():
                    self.issue("MISSING_META", path, "$", "Asset has no paired metadata.")
                if path.is_dir() and path.name.lower() == "resources":
                    self.issue("RESOURCES_DIRECTORY", path, "$", "Special resources directories are forbidden in playable projects.")
            self.index_meta(assets)
            if self.builtin_meta_root:
                self.index_meta(self.builtin_meta_root.resolve(), builtin=True)
            elif (self.project / "settings/v2/packages/v2-local.json").is_file():
                # UUID index generated from editor/assets in the hash-verified GitHub source tree.
                from . import cocos_runtime
                index = json.loads(Path(__file__).with_name("creator_builtins.json").read_bytes())
                if index["engineCommit"] != cocos_runtime.LOCK["engineCommit"]:
                    raise ValueError("内置资源索引与引擎提交不匹配")
                for key, relative in index["builtinUUIDs"].items():
                    if key in self.assets:
                        self.issue("DUPLICATE_UUID", self.assets[key], "$", "Conflicts with a built-in asset UUID.")
                    self.builtin_uuids.add(key)
                    self.assets[key] = Path("builtin") / relative
            self.scan_scripts(assets)
            self.scenes = sorted(assets.rglob("*.scene"))
            self.prefabs = sorted(assets.rglob("*.prefab"))
            if not self.scenes:
                self.issue("MISSING_SCENE", assets, "$", "No saved scene exists.")
            if not self.prefabs:
                self.issue("MISSING_PREFAB", assets, "$", "No real .prefab exists; imported model subassets do not satisfy this requirement.")
            for path in self.scenes + self.prefabs:
                self.inspect_document(path)
            reachable = set(self.scenes)
            pending = list(self.scenes)
            while pending:
                for target in self.asset_edges.get(pending.pop(), set()):
                    if target in self.documents and target not in reachable:
                        reachable.add(target)
                        pending.append(target)
            if self.prefabs and not any(p in reachable for p in self.prefabs):
                self.issue("NO_PREFAB_CONSUMER", assets, "$", "No real prefab is reachable through scene/prefab serialized asset references.")
        # A new local compilation validates the mutable source tree. Prior review
        # records stay intact and are revalidated by cocos / cocos --require-records.
        if not inputs_only:
            self.inspect_records()
        errors = sum(f["severity"] == "error" for f in self.findings)
        return {"schemaVersion": 1, "project": str(self.project), "status": "failed" if errors else "passed",
                "gate": "source-structure" if inputs_only else "mechanical-structure", "releaseApproval": "not-assessed",
                "scope": {"assets": "assets", "scripts": "assets/**/*.ts,js,mjs,cjs", "requireRecords": self.require_records},
                "summary": {"errors": errors, "warnings": sum(f["severity"] == "warning" for f in self.findings),
                            "scenes": len(self.scenes), "prefabs": len(self.prefabs), "inspectedFiles": len(self.inspected)},
                "findings": self.findings, "html": self.html,
                "limitations": ["Static validation cannot prove editing survives initialization/replay; perform the real edit-run-restore trial.",
                                "Static validation cannot prove independent review, gameplay, motion/audio fidelity or channel delivery.",
                                "Script inspection is lexical; aliases via arbitrary data flow and computed member expressions require independent review."]}


def audit_project(project: Path, require_records: bool = False, builtin_meta_root: Path | None = None) -> dict:
    return Gate(project, require_records, builtin_meta_root).run()

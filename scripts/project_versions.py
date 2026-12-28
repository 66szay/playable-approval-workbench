"""Local bridge for versioned playable outputs. Python 3.10+, no dependencies.

Use 'protect' on existing outputs before a build, then 'register' on the new
HTML files. A project folder can be initialized here or in the offline editor.
Standalone commands never inspect or modify Git. Only the paired companion
requests the dedicated git-save transaction after verifying the project.
No command runs a build, rewrites a playable or copies the source project.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

FORMAT = "playable-workbench-project"
LIMIT = 128 * 1024 * 1024


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def uid():
    return str(uuid.uuid4())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def text(obj):
    return (json.dumps(obj, ensure_ascii=False, indent=2) + "\n").encode()


def internal(root, name):
    item = root / ".workbench" / name
    if not item.resolve().is_relative_to(root) or item.resolve() != item:
        raise ValueError("工程管理路径不能通过链接指向其他位置")
    return item


def keypath(root, digest):
    if not isinstance(digest, str) or not re.fullmatch("[a-f0-9]{64}", digest):
        raise ValueError("文件指纹无效")
    return internal(root, "objects/" + digest)


def contents(doc):
    for version in doc["versions"]:
        yield from version["packages"]
    yield from doc["records"]
    yield from doc["drafts"]
    yield from (r["preview"] for r in doc["records"] if r.get("preview"))
    yield from (e["file"] for e in doc["log"] if e.get("file"))


def load(root):
    source = internal(root, "project.json")
    if source.stat().st_size > 48 * 1024**2:
        raise ValueError("工程清单过大")
    data = source.read_bytes()
    doc = json.loads(data)
    if doc.get("format") != FORMAT or doc.get("schemaVersion") != 1:
        raise ValueError("请使用可识别的工作台工程目录")
    parents = {v["id"]: v["parentId"] for v in doc["versions"]}
    packages = {}
    for n, v in enumerate(doc["versions"], 1):
        if v["seq"] != n or len(parents) != len(doc["versions"]) or not v["packages"]:
            raise ValueError("版本序号、标识或包体无效")
        seen = set()
        node = v["id"]
        while node is not None:
            if node in seen or node not in parents:
                raise ValueError("父版本关系无效")
            seen.add(node)
            node = parents[node]
        for file in v["packages"]:
            if file["id"] in packages:
                raise ValueError("包体标识重复")
            packages[file["id"]] = (v["id"], file["sha256"], file["size"])
    if (packages and doc["current"] not in packages) or (not packages and doc["current"] is not None):
        raise ValueError("工程基线损坏")
    for delivery in doc["deliveries"]:
        for item in delivery["items"]:
            if packages.get(item["packageId"]) != (item["versionId"], item["sha256"], item["size"]):
                raise ValueError("交付单引用不一致")
    return doc, data


@contextmanager
def writer(root):
    path = internal(root, ".registering")
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        handle = path.open("x", encoding="utf-8")
    except FileExistsError:
        raise ValueError("已有登记任务，请等待完成，或核对 .registering 是否为中断残留") from None
    try:
        with handle:
            handle.write(str(os.getpid()))
        yield
    finally:
        path.unlink(missing_ok=True)


def write_manifest(root, doc, previous):
    path = internal(root, "project.json")
    # An older workbench could leave this flag on an unpaired project.
    # Never queue offline registrations for a future automatic commit.
    doc.pop("gitPending", None)
    raw = text(doc)
    if len(raw) > 48 * 1024**2:
        raise ValueError("工程清单过大")
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        stage = Path(tmp) / "manifest.tmp"
        stage.write_bytes(raw)
        if (path.read_bytes() if path.exists() else None) != previous:
            raise ValueError("清单被另一窗口改动，请重新读取后再登记")
        os.replace(stage, path)
    if path.read_bytes() != raw:
        raise ValueError("工程清单被外部改动，请停止写入并核对")
    return sha(raw)


def save(root, doc, previous):
    doc["generation"] += 1
    doc["updatedAt"] = now()
    return write_manifest(root, doc, previous)


# The local companion is the only caller of the Git transaction.
# Never put the mutable manifest, review records or private inputs into a commit.
LOCAL = re.compile(
    r"(^|/)(\.workbench|\.git|node_modules|library|temp|logs|__pycache__|\.venv|\.cache|"
    r"inbox|交付包|打包结果|验收|private|试玩参考-[0-9a-f]{20})(/|$)|"
    r"(^|/)(\.env(?:\..*)?|\.npmrc|\.pypirc|\.osupload-mode|.*\.local\.json|"
    r"id_(rsa|ed25519)|credentials\.json|.*\.(pem|key|p12|pfx|keystore|playproj\.zip))$",
    re.I,
)


class Repository:
    def __init__(self, root, initialize=False):
        self.root = root
        self.exe = shutil.which("git")
        if not self.exe:
            raise ValueError("未找到 Git，请安装 Git 并重启本机服务")
        self.env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")
                    or k.upper() == "GIT_CONFIG_GLOBAL"}
        self.env.update(GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1", GIT_NO_REPLACE_OBJECTS="1")
        marker = root / ".git"
        if marker.is_symlink():
            raise ValueError("不能使用链接的 .git 目录")
        if not marker.exists():
            if not initialize:
                raise ValueError("未找到原工程 Git 仓库，请检查工程目录")
            self.run("init", "-q", "-b", "main")
            # Without a global identity, scope the fallback to this new local repo.
            for key, value in (("user.name", "Playable Workbench"), ("user.email", "workbench@localhost")):
                if not self.run("config", "--get", key, allow=(1,)).strip():
                    self.run("config", "--local", key, value)
        if Path(self.read("rev-parse", "--show-toplevel")).resolve() != root:
            raise ValueError("仅支持工程根目录自己的 Git 仓库")
        self.directory = Path(self.read("rev-parse", "--absolute-git-dir")).resolve()
        if marker.is_dir() and self.directory != marker:
            raise ValueError("Git 目录不能通过链接指向其他位置")
        if marker.is_file():
            back = self.directory / "gitdir"
            if (marker.stat().st_nlink != 1 or not back.is_file() or back.is_symlink()
                    or (self.directory / back.read_text("utf-8").strip()).resolve() != marker):
                raise ValueError("Git 工作树与当前工程目录不匹配")

    def run(self, *args, data=None, allow=(), env=None):
        try:
            result = subprocess.run(
                [self.exe, "-c", "core.fsmonitor=false", "--literal-pathspecs", *args],
                cwd=self.root, env=env or self.env, input=data or b"", capture_output=True, timeout=90,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired:
            raise ValueError("Git 操作超时，请检查仓库和提交钩子") from None
        if result.returncode and result.returncode not in allow:
            reason = result.stderr.decode("utf-8", "replace").strip()[-600:]
            raise ValueError("Git " + args[0] + " 失败 · " + (reason or str(result.returncode)))
        return result.stdout

    def read(self, *args, **kwargs):
        return self.run(*args, **kwargs).decode("utf-8").strip()

    def head(self):
        return self.read("rev-parse", "-q", "--verify", "HEAD", allow=(1,))

    def ignore_local(self):
        # Keep a clean source tree without rewriting the project's .gitignore.
        exclude = self.directory / "info" / "exclude"
        if not (self.root / ".git").is_dir() or exclude.resolve() != exclude:
            return
        exclude.parent.mkdir(exist_ok=True)
        if exclude.exists() and (exclude.stat().st_nlink != 1 or exclude.stat().st_size > 1024**2):
            return
        existing = exclude.read_bytes().splitlines() if exclude.exists() else []
        rules = [b"/.workbench/", b"/inbox/", "/交付包/".encode(), "/打包结果/".encode(), "/build/验收/".encode()]
        missing = [rule for rule in rules if rule not in existing]
        if missing:
            with exclude.open("ab") as out:
                out.write(b"\n# Playable Workbench\n" + b"\n".join(missing) + b"\n")

    def matching_commit(self, doc, versions, head):
        # A build may have just been committed by a developer. Require a real
        # change to this exact entry, not an arbitrary later commit at HEAD.
        if not head or len(versions) != 1 or versions[0]["kind"] not in ("script", "detected", "import", "starter"):
            return ""
        files = versions[0]["packages"]
        if len(files) != 1 or not files[0]["paths"]:
            return ""
        path = files[0]["paths"][0]
        if (not re.fullmatch(r"[^\\:\0]+\.html?", path, re.I) or path.startswith("/")
                or set(path.split("/")) & {"", ".", ".."} or LOCAL.search(path)):
            return ""
        commit = self.read("log", "-1", "--format=%H", head, "--", path)
        if not commit or any(v.get("gitCommit") == commit for v in doc["versions"]):
            return ""
        entry = self.run("ls-tree", "-z", commit, "--", path)
        if not entry.startswith((b"100644 blob ", b"100755 blob ")):
            return ""
        blob = entry.split(b"\t", 1)[0].split()[-1].decode()
        data = keypath(self.root, files[0]["sha256"]).read_bytes()
        if self.read("hash-object", "--stdin", data=data) == blob:
            return commit
        if b"\r\n" in data and self.read("hash-object", "--stdin", data=data.replace(b"\r\n", b"\n")) == blob:
            return commit
        return ""

    def commit(self, doc, versions, previous):
        if not versions:
            return ""
        self.ignore_local()
        if not self.read("symbolic-ref", "-q", "HEAD", allow=(1,)):
            raise ValueError("Git 处于分离 HEAD，请切换到本地分支后再保存")
        if any((self.directory / name).exists() for name in
               ("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer")):
            raise ValueError("Git 正在合并或变基，请完成后再保存")
        index = self.directory / "index"
        lock = self.directory / "index.lock"
        try:
            lock.touch(exist_ok=False)
        except FileExistsError:
            raise ValueError("Git 暂存区正忙，请稍后再保存") from None
        try:
            head = self.head()
            if self.run("diff", "--cached", "--name-only", "-z", "--no-ext-diff"):
                raise ValueError("Git 暂存区已有改动，请先自行提交或取消暂存，再保存版本")
            with tempfile.TemporaryDirectory(dir=self.directory, prefix="wb-") as tmp:
                stage = Path(tmp) / "index"
                env = dict(self.env, GIT_INDEX_FILE=str(stage))
                if index.exists():
                    shutil.copyfile(index, stage)
                elif head:
                    self.run("read-tree", head, env=env)
                changes = self.run("ls-files", "-z", "--modified", "--deleted", "--others",
                                   "--exclude-standard", env=env)
                paths = [p for p in set(changes.split(b"\0")) if p and not LOCAL.search(p.decode("utf-8"))]
                if paths:
                    self.run("add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul",
                             data=b"\0".join(paths) + b"\0", env=env)
                if not self.run("diff", "--cached", "--name-only", "-z", "--no-ext-diff", env=env):
                    match = self.matching_commit(doc, versions, head)
                    if match:
                        return match
                if self.head() != head or internal(self.root, "project.json").read_bytes() != previous:
                    raise ValueError("Git 或工程清单已变化，请刷新后重试")
                title = " ".join(versions[-1]["title"].split())
                message = [title, "", "Workbench-Project: " + doc["id"]]
                for v in versions:
                    message.append("Workbench-Version: " + v["id"])
                    message.extend("Workbench-Preview: " + f["sha256"] for f in v["packages"])
                self.run("commit", "--allow-empty", "-q", "-F", "-", env=env,
                         data=("\n".join(message) + "\n").encode())
                os.replace(stage, index)
                return self.head()
        finally:
            lock.unlink(missing_ok=True)


def companion_versions(old, doc, initialize, link_ids):
    # Only explicit ids may attach a commit to versions that already exist.
    # Never infer a backlog from unlinked versions or a stale manifest flag.
    count = len(old["versions"])
    if (not isinstance(initialize, bool) or doc["versions"][:count] != old["versions"]
            or not isinstance(link_ids, list) or not all(isinstance(key, str) for key in link_ids)):
        raise ValueError("Git 关联请求或历史版本无效")
    added = doc["versions"][count:]
    if added:
        if initialize or link_ids or any("gitCommit" in v for v in added):
            raise ValueError("不能同时登记新版本和关联旧版本")
        return added
    if link_ids:
        wanted = set(link_ids)
        versions = [v for v in doc["versions"] if v["id"] in wanted and not v.get("gitCommit")]
        if len(versions) != len(link_ids):
            raise ValueError("Git 关联版本不存在、重复或已关联")
        return versions
    if not initialize:
        raise ValueError("没有要关联的 Git 版本")
    if old["current"]:
        current = find_base(old, "current")
        if not current.get("gitCommit"):
            return [doc["versions"][current["seq"] - 1]]
    return []


def companion_save(root, request):
    with writer(root):
        old, previous = load(root)
        doc = request["doc"]
        if (request["stamp"] != sha(previous) or old["id"] != doc["id"] or old["archived"] or doc["archived"]
                or doc["generation"] != old["generation"] + 1):
            raise ValueError("工程清单已变化，请重新打开后再保存")
        versions = companion_versions(old, doc, request["init"], request.get("linkIds", []))
        if len(text(doc)) + 100 * len(versions) > 48 * 1024**2:
            raise ValueError("工程清单过大")
        for v in versions:
            for f in v["packages"]:
                path = keypath(root, f["sha256"])
                if path.stat().st_size != f["size"] or sha(path.read_bytes()) != f["sha256"]:
                    raise ValueError("版本原件已变化，请重新核对")
        repo = Repository(root, request["init"])
        commit = repo.commit(doc, versions, previous)
        for version in versions:
            version["gitCommit"] = commit
        stamp = write_manifest(root, doc, previous)
        return dict(stamp=stamp)


def event(doc, message, version=None):
    doc["log"].append(dict(at=now(), text=message, versionId=version))


def create(root, name, engine, source="", brief=""):
    if not name.strip() or len(name) > 120:
        raise ValueError("请提供有效的工程名称")
    with writer(root):
        if internal(root, "project.json").exists():
            raise ValueError("目录已有工程，未覆盖")
        doc = dict(
            format=FORMAT,
            schemaVersion=1,
            id=uid(),
            name=name,
            engine=engine,
            source=source,
            brief=brief,
            generation=0,
            createdAt=now(),
            updatedAt=now(),
            archived=False,
            current=None,
            versions=[],
            records=[],
            drafts=[],
            deliveries=[],
            log=[],
        )
        event(doc, "建立工作台工程")
        save(root, doc, None)
        return doc


def find_base(doc, selector):
    if selector in ("root", "unknown"):
        return None
    for v in doc["versions"]:
        if selector == "current" and any(f["id"] == doc["current"] for f in v["packages"]):
            return v
        if selector == v["id"] or (selector.lstrip("#").isdigit() and int(selector.lstrip("#")) == v["seq"]):
            return v
    raise ValueError("找不到指定基线。首版请明确使用 --parent root 或 --parent unknown")


def archive_bytes(root, file, data):
    digest = sha(data)
    target = keypath(root, digest)
    target.parent.mkdir(exist_ok=True)
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            stage = Path(tmp) / "object"
            stage.write_bytes(data)
            try:
                os.link(stage, target)
            except FileExistsError:
                pass
            except OSError:
                with target.open("xb") as out:
                    out.write(data)
    if target.stat().st_size != len(data) or sha(target.read_bytes()) != digest:
        raise ValueError("归档内容不匹配，请检查 " + file.name)
    return digest


def register(root, files, title, parent, branch=None, note="", source="", author="", protect=False, spec="",
             *, expected=None):
    if not files:
        raise ValueError("至少指定一份自包含 HTML")
    if not title.strip() or len(title) > 120:
        raise ValueError("标题须为 1 至 120 个字符")
    with writer(root):
        doc, previous = load(root)
        base = find_base(doc, parent)
        original = {f["sha256"] for v in doc["versions"] for f in v["packages"]}
        # Optional compare-and-swap for a single audited development build.
        # Keep manual registration (including intentional duplicates) unchanged.
        if expected is not None:
            if len(files) != 1 or protect or doc["archived"] or previous != expected["manifest"]:
                raise ValueError("登记前工程已变化或无法写入，请重新核对工作包")
            if expected["sha256"] in original:
                raise ValueError("此包已留版，请核对当前版本后复用")
        packages = []
        for raw in files:
            path = Path(raw).resolve(strict=True)
            if path.suffix.lower() not in (".html", ".htm") or not 0 < path.stat().st_size <= LIMIT:
                raise ValueError("只接受不超过 128 MiB 的自包含 HTML")
            data = path.read_bytes()
            if expected is not None and sha(data) != expected["sha256"]:
                raise ValueError("登记前入口内容已变化，请重新验收")
            if not re.search(r"<[a-zA-Z][\s\S]*>", data.decode("utf-8")):
                raise ValueError("缺少 HTML 标记 · " + path.name)
            digest = archive_bytes(root, path, data)
            if protect and digest in original:
                continue
            rel = path.relative_to(root).as_posix() if path.is_relative_to(root) else path.name
            inputs = []
            if base:
                matched = [f for f in base["packages"] if f["name"] == path.name]
                if len(matched) == 1:
                    inputs.append(matched[0]["id"])
                elif len(base["packages"]) == len(files) == 1:
                    inputs.append(base["packages"][0]["id"])
            packages.append(
                dict(
                    id=uid(),
                    name=path.name,
                    paths=[rel],
                    sha256=digest,
                    size=len(data),
                    spec=spec,
                    inputs=inputs,
                )
            )
        if not packages:
            return dict(protected=True, added=0, message="原件均已归档")
        branch = (branch or (base["branch"] if base else "主线")).strip()
        if not branch or len(branch) > 64:
            raise ValueError("分支名称须为 1 至 64 个字符")
        if base and any(v["parentId"] == base["id"] and v["branch"] == branch for v in doc["versions"]):
            raise ValueError("基线已有此分支的后续版本，请用 --branch 指定新的分支名称")
        v = dict(
            id=uid(),
            seq=len(doc["versions"]) + 1,
            at=now(),
            title=title,
            note=note,
            branch=branch,
            parentId=base["id"] if base else None,
            origin="confirmed" if base else parent,
            kind="script",
            source=source,
            author=author,
            packages=packages,
        )
        doc["versions"].append(v)
        if not protect or doc["current"] is None:
            doc["current"] = packages[0]["id"]
        event(doc, ("构建前保护" if protect else "登记构建") + " · " + title, v["id"])
        save(root, doc, previous)
        return v


def verify(root, export=None):
    doc, data = load(root)
    objects = {f["sha256"]: f["size"] for f in contents(doc)}
    if export and (sum(objects.values()) > 1024**3 or len(objects) > 50000):
        raise ValueError("超出便携工程容量，请保留目录")
    for digest, size in objects.items():
        item = keypath(root, digest)
        if not 0 < size <= LIMIT or item.stat().st_size != size or sha(item.read_bytes()) != digest:
            raise ValueError("历史原件指纹或长度不匹配 · " + digest)
    if export:
        export = Path(export)
        if not export.name.endswith(".playproj.zip"):
            raise ValueError("备份文件使用 .playproj.zip 后缀")
        with tempfile.TemporaryDirectory(dir=export.parent) as tmp:
            target = Path(tmp) / "archive.zip"
            with zipfile.ZipFile(target, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=4) as z:
                z.writestr("project.json", data)
                z.writestr("project.sha256", sha(data))
                for digest in objects:
                    block = keypath(root, digest).read_bytes()
                    if sha(block) != digest:
                        raise ValueError("导出时原件已变化")
                    z.writestr("objects/" + digest, block)
            if internal(root, "project.json").read_bytes() != data:
                raise ValueError("导出时工程已变化")
            with export.open("xb") as out, target.open("rb") as stream:
                while chunk := stream.read(1024**2):
                    out.write(chunk)
    return dict(
        name=doc["name"],
        generation=doc["generation"],
        versions=len(doc["versions"]),
        current=doc["current"],
        files=len(objects),
        bytes=sum(objects.values()),
        verified=True,
    )


def main():
    parser = argparse.ArgumentParser(description="保留构建前原件，登记新的工作台版本。文件路径相对调用目录。")
    parser.add_argument("--project", required=True, type=Path, help="工作台工程根目录")
    actions = parser.add_subparsers(dest="action", required=True)
    init = actions.add_parser("init", help="建立空白工程")
    init.add_argument("--name", required=True)
    init.add_argument("--engine", choices=["auto", "html", "team-html", "cocos"], default="auto")
    init.add_argument("--source", default="")
    for name in ("protect", "register"):
        sub = actions.add_parser(name, help="保护待覆盖原件" if name == "protect" else "登记新构建")
        sub.add_argument("files", type=Path, nargs="+")
        sub.add_argument(
            "--title", default="构建前存档" if name == "protect" else None, required=name == "register"
        )
        sub.add_argument("--note", default="")
        sub.add_argument("--author", default="")
        sub.add_argument("--source", default="", help="可核对的源码提交或构建依据")
        sub.add_argument("--spec", default="")
        if name == "register":
            sub.add_argument("--parent", required=True, help="基线编号、版本 ID、current、root 或 unknown")
            sub.add_argument("--branch")
    actions.add_parser("verify", help="逐项核验已保存的文件")
    actions.add_parser("status", help="显示版本与基线")
    actions.add_parser("git-save", help=argparse.SUPPRESS)
    exp = actions.add_parser("backup", help="导出工程备份，不覆盖同名文件")
    exp.add_argument("output", type=Path)
    args = parser.parse_args()
    root = args.project.resolve()
    if args.action == "git-save":
        result = companion_save(root, json.load(sys.stdin))
    elif args.action == "init":
        result = create(root, args.name, args.engine, args.source)
    elif args.action in ("protect", "register"):
        result = register(
            root,
            args.files,
            args.title,
            getattr(args, "parent", "unknown"),
            getattr(args, "branch", None),
            args.note,
            args.source,
            args.author,
            args.action == "protect",
            args.spec,
        )
    elif args.action == "status":
        doc, _ = load(root)
        result = {k: doc[k] for k in ("id", "name", "engine", "generation", "current", "versions")}
    else:
        result = verify(root, getattr(args, "output", None))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as exc:
        sys.exit("登记失败 · " + str(exc))

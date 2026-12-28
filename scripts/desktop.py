"""Build a portable x64 GUI with a private, console-free collaboration backend."""

import json
import os
import shutil
import subprocess
import tempfile
import time
import zipfile
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "artifacts"
EVIDENCE = ROOT / "evidence" / "v21"
EXE = "试玩工作台.exe"
VERSION = json.loads((ROOT / "src/release-config.json").read_bytes())["version"]
NAME = f"试玩工作台-v{VERSION}-Windows"
PROJECT = ROOT / "desktop/Workbench.csproj"
RUNTIME = "v24.15.0"
LICENSE_HASH = "4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18"


def run(*args, cwd_override=ROOT, **options):
    options.setdefault("capture_output", True)
    result = subprocess.run(
        list(args), cwd=cwd_override, creationflags=subprocess.CREATE_NO_WINDOW, check=False, **options
    )
    if result.returncode:
        for text in [result.stdout, result.stderr]:
            if text:
                print(text if isinstance(text, str) else text.decode("utf-8", errors="replace"))
        result.check_returncode()
    return result


def node_runtime(dest):
    exe = Path(shutil.which("node.exe")).resolve()
    version = run(exe, "--version", capture_output=True, text=True).stdout.strip()
    if version != RUNTIME:
        raise ValueError("Windows release builds require Node.js " + RUNTIME)
    machine = run(exe, "-p", "process.arch", capture_output=True, text=True).stdout.strip()
    if machine != "x64":
        raise ValueError("Use x64 Node.js")
    target = ART / f"Node-{version}-LICENSE"
    if not target.exists():
        url = f"https://raw.githubusercontent.com/nodejs/node/{version}/LICENSE"
        with urlopen(url, timeout=45) as response:
            data = response.read()
        if sha256(data).hexdigest() != LICENSE_HASH:
            raise ValueError("Node license checksum changed")
        target.write_bytes(data)
    if sha256(target.read_bytes()).hexdigest() != LICENSE_HASH:
        raise ValueError("Invalid Node license")
    shutil.copyfile(exe, dest / "node.exe")
    shutil.copyfile(target, dest / "Node-LICENSE.txt")


def host(folder, qa):
    run("dotnet", "restore", PROJECT, "--locked-mode", "--nologo")
    with tempfile.TemporaryDirectory(prefix="wb-dotnet-") as output:
        run(
            "dotnet",
            "build",
            PROJECT,
            "-c",
            "Release",
            "--no-restore",
            "--nologo",
            "-p:DesktopQA=" + str(qa).lower(),
            "-o",
            output,
        )
        support = folder / "app/desktop"
        support.mkdir(parents=True, exist_ok=True)
        for file in [
            EXE,
            "Microsoft.Web.WebView2.Core.dll",
            "Microsoft.Web.WebView2.WinForms.dll",
            "WebView2Loader.dll",
        ]:
            shutil.copyfile(Path(output) / file, (folder if file == EXE else support) / file)
    version = json.loads((ROOT / "desktop/packages.lock.json").read_bytes())["dependencies"][
        ".NETFramework,Version=v4.8"
    ]["Microsoft.Web.WebView2"]["resolved"]
    cache = Path(os.environ.get("NUGET_PACKAGES", Path.home() / ".nuget/packages"))
    for file in ["LICENSE.txt", "NOTICE.txt"]:
        shutil.copyfile(cache / "microsoft.web.webview2" / version / file, support / file)


def stage_runtime(app):
    """Shared Windows Node runtime, examples, licenses and locked production dependencies."""
    app.mkdir(parents=True, exist_ok=True)
    node_runtime(app)
    for path in [
        "LICENSE",
        "package.json",
        "package-lock.json",
        "examples/approval-demo.html",
        "examples/collaboration-profile.json",
        "scripts/project_versions.py",
        "vendor/package.json",
        "vendor/fflate/LICENSE",
        "vendor/fflate/fflate-0.8.2.min.js",
        "vendor/acorn/LICENSE",
        "vendor/spine/LICENSE-4.2",
        "vendor/three/LICENSE",
        "vendor/three/preview-0.171.0.js",
    ]:
        target = app / path
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / path, target)
    lock = json.loads((ROOT / "package-lock.json").read_bytes())
    for path, meta in lock["packages"].items():
        if not path.startswith("node_modules/") or meta.get("dev"):
            continue
        pkg = ROOT / path
        if not pkg.exists() and meta.get("optional"):
            continue
        if json.loads((pkg / "package.json").read_bytes())["version"] != meta["version"]:
            raise ValueError("Dependency mismatch " + path)
        shutil.copytree(
            pkg,
            app / path,
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns("node_modules", ".*", "*.log", "__pycache__", "*.cmd", "*.bat"),
        )


def stage(folder, qa=False):
    host(folder, qa)
    app = folder / "app"
    stage_runtime(app)
    for path in ["distribution", "src", "companion", "docs"]:
        shutil.copytree(
            ROOT / path,
            app / path,
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns(".*", "*.log", "__pycache__"),
        )
    run(app / "node.exe", "companion/desktop.js", input=b'{"type":"stop"}\n', cwd_override=app)
    print("Built", folder / EXE, flush=True)


def build_zip(folder):
    dest = ART / (NAME + ".zip")
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for item in sorted(folder.rglob("*")):
            if not item.is_file():
                continue
            file = item.relative_to(folder)
            if file.name in ("runtime.json", "auth.json", "desktop.json") or file.suffix.lower() in (
                ".cmd",
                ".bat",
                ".db",
                ".sqlite",
                ".env",
                ".log",
                ".toml",
            ):
                raise ValueError("Unexpected file " + str(file))
            info = zipfile.ZipInfo((Path(NAME) / file).as_posix(), (2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, item.read_bytes(), compresslevel=6)
    with zipfile.ZipFile(dest) as z:
        if z.testzip() or z.read(NAME + "/" + EXE)[:2] != b"MZ":
            raise ValueError("Invalid desktop package")
    info = {
        "version": VERSION,
        "path": str(dest),
        "bytes": dest.stat().st_size,
        "sha256": sha256(dest.read_bytes()).hexdigest(),
        "exeSha256": sha256((folder / EXE).read_bytes()).hexdigest(),
        "node": RUNTIME,
    }
    (EVIDENCE / "package.json").write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    print(info)


def exercise(folder, live):
    with tempfile.TemporaryDirectory(prefix="wb-desktop-", dir=Path.home() / "Documents") as scratch:
        env = dict(
            os.environ, WORKBENCH_QA_HOME=str(Path(scratch) / "开发测试"), WORKBENCH_QA_OUT=str(EVIDENCE)
        )
        env["WORKBENCH_QA_LIVE"] = "demo" if live else ""
        if live:
            shutil.copyfile(
                ROOT / "tests/collaboration/desktop-ephemeral.mjs", folder / "app/desktop-ephemeral.mjs"
            )
        # Simulate Explorer startup without Codex Desktop, npm, or Node in PATH.
        env["PATH"] = os.pathsep.join(
            [str(Path(os.environ["SystemRoot"]) / "System32"), os.environ["SystemRoot"]]
        )
        with subprocess.Popen(
            [str(folder / EXE)], cwd=folder, env=env, creationflags=subprocess.CREATE_NO_WINDOW
        ) as child:
            try:
                result = child.wait(timeout=340 if live else 210)
            except subprocess.TimeoutExpired:
                child.kill()
                raise
        # WebView2 child processes release their profile briefly after the form exits.
        for attempt in range(35):
            try:
                profile = Path(scratch) / "开发测试" / "DesktopWebView"
                if profile.exists() and profile.resolve().is_relative_to(Path(scratch).resolve()):
                    shutil.rmtree(profile)
                break
            except PermissionError:
                time.sleep(0.2)
        if result:
            failure = EVIDENCE / "desktop-failure.txt"
            if failure.exists():
                print(failure.read_text("utf-8-sig")[-1500:])
            raise RuntimeError("Desktop QA failed: " + str(result))
        if live:
            thread = json.loads((EVIDENCE / "live-thread.json").read_bytes())
            turn = json.loads((EVIDENCE / "live-turn.json").read_bytes())
            assert turn["model"] == thread["selected"]
            tools = json.loads((EVIDENCE / "live-tools.json").read_bytes())
            proof = json.loads((EVIDENCE / "live-verification.json").read_bytes())
            points = [f["checks"][0]["after"] for f in proof["artifacts"] if f["kind"] == "html"]
            assert (
                points == [7, 7]
                and thread["actual"] == thread["selected"]
                and thread["sandbox"] == "readOnly"
            )
            assert all(
                any(item.endswith(op) for item in tools)
                for op in ["wb_context_get", "wb_review_get", "wb_batch_plan", "wb_batch_submit"]
            )
            assert (
                proof["plan"]["exporterSha256"]
                == json.loads((ROOT / "distribution/release.json").read_bytes())["sha256"]
            )
            print(thread, turn, tools, points)
            return
        report = json.loads((EVIDENCE / "desktop.json").read_bytes())
        if report.get("status") != "passed":
            raise RuntimeError("No desktop QA result")
        print(report)


def main():
    parser = ArgumentParser()
    parser.add_argument("--qa", action="store_true")
    parser.add_argument(
        "--live",
        action="store_true",
        help="Real model turn using only the bundled demo. Consumes account quota.",
    )
    parser.add_argument("--no-zip", action="store_true")
    parser.add_argument("--host-only", action="store_true")
    args = parser.parse_args()
    ART.mkdir(exist_ok=True)
    EVIDENCE.mkdir(exist_ok=True, parents=True)
    if json.loads((ROOT / "distribution/release.json").read_bytes())["version"] != VERSION:
        raise ValueError("Rebuild distribution before packaging")
    if args.live and not args.qa:
        parser.error("--live requires --qa")
    if args.qa:
        folder = ART / "desktop-qa"
        if args.host_only:
            host(folder, True)
            for rel in ["distribution", "companion", "src"]:
                shutil.copytree(ROOT / rel, folder / "app" / rel, dirs_exist_ok=True)
        else:
            stage(folder, True)
        exercise(folder, args.live)
        return
    if args.host_only:
        parser.error("--host-only applies only to --qa")
    # Always build the distributable in a fresh directory. Never repack user
    # files from a previously opened app directory.
    with tempfile.TemporaryDirectory(prefix="wb-stage-", dir=ART) as staging:
        folder = Path(staging) / NAME
        stage(folder)
        if not args.no_zip:
            build_zip(folder)
        shutil.copytree(folder, ART / NAME, dirs_exist_ok=True)


if __name__ == "__main__":
    main()

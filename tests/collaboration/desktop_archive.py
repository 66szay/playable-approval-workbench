"""Run the shipped Windows GUI from a fresh, isolated extraction with no CLI on PATH."""

import json
import os
import struct
import subprocess
import tempfile
import time
import zipfile
from hashlib import sha256
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "evidence" / "v21"
release = json.loads((ROOT / "distribution/release.json").read_bytes())
name = "试玩工作台-v" + release["version"] + "-Windows"
package = ROOT / "artifacts" / (name + ".zip")
record = json.loads((OUT / "package.json").read_bytes())
assert record["sha256"] == sha256(package.read_bytes()).hexdigest()
with tempfile.TemporaryDirectory(prefix="wb-extract-") as folder:
    parent = Path(folder) / "独立解压 测试"
    with zipfile.ZipFile(package) as z:
        entries = z.namelist()
        assert len(entries) == len({n.lower() for n in entries})
        assert z.testzip() is None
        for n in entries:
            assert n.startswith(name + "/") and ".." not in PurePosixPath(n).parts
            assert "\\" not in n and ":" not in n
            assert not n.lower().endswith(
                (
                    ".cmd",
                    ".bat",
                    ".env",
                    ".toml",
                    ".log",
                    ".db",
                    ".sqlite",
                    "auth.json",
                    "runtime.json",
                    "desktop.json",
                )
            )
            assert not any(
                part in {".codex", ".git", "evidence", "DesktopWebView"} for part in PurePosixPath(n).parts
            )
        z.extractall(parent)
    window = parent / name
    exe = window / "试玩工作台.exe"
    assert {p.name for p in window.iterdir()} == {"app", exe.name}
    raw = exe.read_bytes()
    assert sha256(raw).hexdigest() == record["exeSha256"]
    assert raw == (ROOT / "artifacts" / name / exe.name).read_bytes()
    pe = struct.unpack_from("<I", raw, 60)[0]
    assert raw[:2] == b"MZ" and raw[pe : pe + 4] == b"PE\0\0"
    assert struct.unpack_from("<H", raw, pe + 4)[0] == 0x8664
    assert struct.unpack_from("<H", raw, pe + 24 + 68)[0] == 2, "Expected Windows GUI subsystem"
    assert b"DESKTOP_QA" not in raw and "WORKBENCH_QA_HOME".encode("utf-16le") not in raw
    assert not (window / "app/desktop-ephemeral.mjs").exists()
    for n, k in [("playable-workbench.html", "sha256"), ("playable-workbench-lite.html", "liteSha256")]:
        local = window / "app/distribution" / n
        assert sha256(local.read_bytes()).hexdigest() == release[k]
    for file in [
        "LICENSE",
        "node.exe",
        "Node-LICENSE.txt",
        "desktop/WebView2Loader.dll",
        "desktop/LICENSE.txt",
        "desktop/NOTICE.txt",
        "vendor/fflate/LICENSE",
        "vendor/acorn/LICENSE",
        "vendor/three/LICENSE",
        "vendor/spine/LICENSE-4.2",
    ]:
        assert (window / "app" / file).is_file(), file
    tmp = Path(folder) / "profile"
    tmp.mkdir()
    env = dict(os.environ, TEMP=str(tmp), TMP=str(tmp))
    env["PATH"] = os.pathsep.join(
        [str(Path(os.environ["SystemRoot"]) / "System32"), os.environ["SystemRoot"]]
    )
    subprocess.run(
        [str(exe), "--self-check"],
        env=env,
        timeout=110,
        cwd=folder,
        check=True,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    data = list(tmp.glob("workbench-check-*"))
    assert len(data) == 1 and (data[0] / "demo/source.html").is_file(), "The native service did not start"
    assert not list(data[0].rglob("runtime.json")), "The window did not shut down its service"
    assert not list(window.rglob("runtime.json"))
    record.update(
        files=len(entries),
        cleanExtract=True,
        subsystem="Windows GUI x64",
        shaVerified=True,
        check="native EXE, normal close",
        privateProfile=True,
        noSystemNode=True,
        lockReleased=True,
    )
    # WebView2 releases its profile asynchronously after the top window closes.
    time.sleep(1.5)
(OUT / "desktop-archive.json").write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
print(record)

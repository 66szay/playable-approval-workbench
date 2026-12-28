"""Stage the two browser entry points and their optional Windows x64 local service."""

import json
import shutil
import tempfile
import zipfile
from hashlib import sha256
from pathlib import Path

from desktop import ART, ROOT, VERSION, run, stage_runtime

NAME = "试玩工作台-HTML协同版"
LAUNCHERS = ROOT / "scripts/browser-launcher"


def stage_backend(app):
    stage_runtime(app)
    # The CLI reads these tools directly. They are not JS import dependencies.
    for name in ("playable-workbench-dev", "playable-parameter-shell"):
        folder = Path("src/skills") / name
        shutil.copytree(ROOT / folder, app / folder, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    # Discover the shared src/ modules via the existing build tool. Copy originals
    # so that the service can still locate its files relative to import.meta.url.
    modules = run(
        app / "node.exe", "--input-type=module", "--eval",
        """
        import { buildSync } from 'esbuild';
        import { readdirSync } from 'node:fs';
        const entryPoints = readdirSync('companion')
          .filter(name => name.endsWith('.js') && name !== 'desktop.js')
          .map(name => 'companion/' + name);
        const { metafile } = buildSync({
          entryPoints, platform: 'node', format: 'esm', packages: 'external',
          bundle: true, write: false, metafile: true, outdir: 'out'
        });
        console.log(JSON.stringify(Object.keys(metafile.inputs)));
        """,
    )
    for path in json.loads(modules.stdout):
        if not path.startswith(("companion/", "src/")) or ".." in Path(path).parts:
            raise ValueError("Unexpected backend input " + path)
        target = app / path
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / path, target)


def stage(folder):
    app = folder / "app"
    stage_backend(app)
    for file in ("playable-workbench.html", "playable-workbench-lite.html", "release.json", "reference-cover.js"):
        shutil.copyfile(ROOT / "distribution" / file, folder / file)
    if json.loads((folder / "release.json").read_bytes())["version"] != VERSION:
        raise ValueError("Rebuild distribution before packaging")
    if not any(LAUNCHERS.glob("*.cmd")):
        raise ValueError("Missing browser launch scripts")
    for file in LAUNCHERS.iterdir():
        if file.is_file() and file.suffix.lower() in (".cmd", ".txt"):
            content = file.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            (folder / file.name).write_bytes(content)

    # Use a sibling of the staged package for the demo database. The probe
    # validates both HTML digests and never launches a browser or Codex.
    run(
        app / "node.exe", "--input-type=module", "--eval",
        """
        import { startService } from './companion/service.js';
        const server = await startService({
          port: 0, dataDir: '../../probe', cli: { error: 'package check' }
        });
        try {
          for (const path of ['/', '/lite']) {
            const response = await fetch(server.origin + path);
            if (!response.ok) throw Error('Browser entry failed ' + path);
            await response.arrayBuffer();
          }
        } finally {
          await server.close();
        }
        """,
        cwd_override=app, timeout=30,
    )


def build_zip(folder):
    archive = folder.with_suffix(".zip")
    with zipfile.ZipFile(archive, "w") as package:
        for item in sorted(folder.rglob("*")):
            if not item.is_file():
                continue
            rel = item.relative_to(folder)
            if (
                rel.name in {"runtime.json", "auth.json", "desktop.json"}
                or rel.suffix.lower() in {".bat", ".env", ".db", ".sqlite", ".log", ".toml", ".dll"}
                or (rel.suffix.lower() == ".cmd" and item.parent != folder)
                or (rel.suffix.lower() == ".exe" and rel != Path("app/node.exe"))
            ):
                raise ValueError("Unexpected package file " + str(rel))
            info = zipfile.ZipInfo((Path(NAME) / rel).as_posix(), (2020, 1, 1, 0, 0, 0))
            package.writestr(info, item.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
    with zipfile.ZipFile(archive) as package:
        if package.testzip():
            raise ValueError("Invalid browser archive")
    return archive


def main():
    ART.mkdir(exist_ok=True)
    # Stage outside the checkout so missing dependencies cannot resolve via
    # the development node_modules and previous user files cannot enter the ZIP.
    with tempfile.TemporaryDirectory(prefix="wb-html-") as scratch:
        folder = Path(scratch) / NAME
        stage(folder)
        archive = build_zip(folder)
        # A previous service can still own the identical Node executable.
        # Do not reopen a running binary for writing or terminate its sessions.
        def update(source, target):
            path = Path(target)
            if path.name == "node.exe" and path.is_file() and path.read_bytes() == Path(source).read_bytes():
                return target
            return shutil.copy2(source, target)

        shutil.copytree(folder, ART / NAME, dirs_exist_ok=True, copy_function=update)
        dest = ART / archive.name
        shutil.copyfile(archive, dest)
        print(dest, dest.stat().st_size, "bytes", sha256(dest.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()

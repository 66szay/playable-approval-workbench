"""Build the optional offline Explorer helper alongside the two standalone HTML files."""
import os
import shutil
import subprocess
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def build(folder, qa=False):
    folder.mkdir(exist_ok=True, parents=True)
    exe = folder / ("FolderHelperQA.exe" if qa else "工程文件夹助手.exe")
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    subprocess.run(
        [
            str(compiler), "/nologo", "/target:winexe", "/optimize+", "/codepage:65001",
            "/win32icon:" + str(ROOT / "desktop/workbench.ico"),
            "/win32manifest:" + str(ROOT / "desktop/workbench.manifest"),
            "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", "/out:" + str(exe),
            *(["/define:FOLDER_QA"] if qa else []), str(ROOT / "scripts/FolderHelper.cs"),
        ],
        cwd=ROOT,
        check=True,
    )
    return exe


if __name__ == "__main__":
    target = ROOT / "artifacts" / "HTML工程文件夹助手"
    files = [build(target)]
    for html in ("playable-workbench.html", "playable-workbench-lite.html"):
        files.append(shutil.copyfile(ROOT / "distribution" / html, target / html))
    archive = target.with_suffix(".zip")
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
        for file in files:
            bundle.write(file, target.name + "/" + file.name)
    print(archive)

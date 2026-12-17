"""Run the actual provider templates in an isolated scratch copy, never a production projects directory."""

from pathlib import Path
import argparse
import json
import os
import shutil
import sys
import tempfile

HERE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(HERE / "scripts"))
from kbtools.projects import ROUTES, create_project
from kbtools.operations import create_game, install, archive_library, audit
from kbtools.project_runner import inspect
from kbtools.portal import refresh


def run(source, archive, out):
    out.mkdir(parents=True, exist_ok=True)
    for k in ("CODEX_THREAD_ID", "CODEX_SESSION_ID"):
        os.environ.pop(k, None)
    report = {}
    with tempfile.TemporaryDirectory(dir=out) as test_dir:
        root = Path(test_dir).resolve()
        for engine, route in ROUTES.items():
            repo = source / route["provider"]
            dest = root / route["provider"]
            dest.mkdir(parents=True, exist_ok=True)
            paths = {
                "html": ["SKILL.md", "assets", "scripts"],
                "team-html": [
                    ".agents",
                    "tools",
                    "workflow.py",
                    "README.md",
                    "VERSION",
                    "AGENTS.md",
                    "package.json",
                ],
                "cocos": [
                    "assets/production-records.template.json",
                    "SKILL.md",
                    "README.md",
                    "workflow.py",
                ],
            }
            for path in paths[engine]:
                a, b = repo / path, dest / path
                if not a.exists():
                    raise ValueError(str(a))
                b.parent.mkdir(parents=True, exist_ok=True)
                if a.is_file():
                    shutil.copy2(a, b)
                else:
                    shutil.copytree(
                        a,
                        b,
                        ignore=shutil.ignore_patterns(
                            "node_modules", "dist", "__pycache__", ".venv", "projects", ".git"
                        ),
                    )
            (dest / "projects").mkdir(exist_ok=True)
            workspace = root / "knowledge-center/workspaces" / engine
            create_project(archive, workspace, engine=engine, brief="临时回归夹具，不写入用户工程。")
            label = "example-" + engine
            result = create_game(root, workspace, label)
            game = Path(result["project"])
            refs = game / "knowledge-inputs"
            seen = inspect(refs)
            assert seen["entries"] and seen["verifiedBlobs"]
            assert (refs / "design/需求.md").is_file()
            assert (refs / "design/selection.json").is_file()
            assert (refs / "workflow.py").read_bytes() == (workspace / "workflow.py").read_bytes()
            assert not (game / "workbench.approval.json").exists()
            if engine == "cocos":
                assert (game / "design/production-records.template.json").is_file() and not (
                    game / "assets"
                ).exists()
            else:
                assert (game / "src/sdk.js").is_file() and (game / "tools/build_single_html.py").is_file()
            try:
                create_game(root, workspace, label)
            except ValueError as exc:
                assert "拒绝覆盖" in str(exc)
            else:
                raise AssertionError("Existing directory was not protected")
            report[engine] = {
                "entry": route["provider"],
                "stage": result["state"],
                "entries": seen["entries"],
                "blobs": seen["verifiedBlobs"],
                "existingProtected": True,
            }
            print(engine, report[engine], flush=True)
        first = install(root, archive)
        assert first["result"] == "installed"
        assert install(root, archive)["result"] == "unchanged"
        info = audit(root)
        assert info["issues"] == [], info
        index = refresh(root)
        assert index["libraries"] == 1 and Path(index["index"]).exists()
        archived = archive_library(root, first["id"])
        assert not audit(root)["libraries"]
        assert install(root, Path(archived["archived"]))["result"] == "installed"
        report["registry"] = {
            "imported": True,
            "idempotent": True,
            "archived": True,
            "restored": True,
            "issues": info["issues"],
        }
        print(report["registry"])
    (out / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf8")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", required=True, type=Path)
    p.add_argument("--library", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    args = p.parse_args()
    run(args.root.resolve(), args.library.resolve(), args.out.resolve())

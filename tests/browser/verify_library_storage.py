"""Verify an imported archive stays independent after its original file moves."""

from contextlib import contextmanager
from hashlib import sha256
import argparse
import json
from pathlib import Path
import shutil
import tempfile
import time
from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH


def digest(path):
    result = sha256()
    with path.open("rb") as data:
        while chunk := data.read(1048576):
            result.update(chunk)
    return result.hexdigest()


@contextmanager
def isolated(pw, profile):
    options = {"channel": "chrome", "args": ["--enable-unsafe-swiftshader"]}
    if profile:
        context = pw.chromium.launch_persistent_context(
            str(profile), **options, accept_downloads=True, offline=True
        )
        try:
            yield context.pages[0]
        finally:
            context.close()
    else:
        browser = pw.chromium.launch(**options)
        try:
            yield browser.new_page(offline=True, accept_downloads=True)
        finally:
            browser.close()


def exercise(pw, library, persistent, out):
    errors = []
    options = "profile" if persistent else "temporary"
    with tempfile.TemporaryDirectory(dir=out) as work:
        temp = Path(work).resolve()
        # Only this test copy is ever renamed.
        source = temp / "导入副本.playkb.zip"
        shutil.copyfile(library, source)
        profile = temp / "profile" if persistent else None
        with isolated(pw, profile) as page:
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("dialog", lambda d: d.accept())
            page.goto(WORKBENCH.as_uri())
            loc = page.locator
            loc("#library-open").click()
            expect(loc("#kb-empty")).to_be_visible()
            start = time.monotonic()
            loc("#kb-import-file").set_input_files(source)
            expect(loc("#kb-grid article").first).to_be_visible(timeout=180000)
            imported = time.monotonic() - start
            expect(loc("#kb-storage")).to_have_attribute("data-temporary", "false")
            loc("#kb-grid .kb-check").first.click()
            expect(loc("#kb-selected-view")).to_have_text("已选 1")
            source.rename(temp / "已移动的测试副本.playkb.zip")
            loc("#kb-nav [data-kind=spine]").click()
            expect(loc("#kb-preview .kb-preview")).to_have_attribute("data-status", "ready", timeout=35000)
            page.goto("about:blank")
            start = time.monotonic()
            page.goto(WORKBENCH.as_uri())
            loc("#library-open").click()
            expect(loc("#kb-selected-view")).to_have_text("已选 1", timeout=60000)
            expect(loc("#kb-preview .kb-preview")).to_have_attribute("data-status", "ready", timeout=35000)
            reopened = time.monotonic() - start
            loc("#kb-manage").click()
            with page.expect_download(timeout=115000) as hit:
                loc("#kb-export-all").click()
            archive = temp / "整库导出.zip"
            hit.value.save_as(archive)
            check = digest(archive)
            assert check == digest(library)
            loc("#kb-manage").click()
            loc(".kb-delete").first.click()
            expect(loc("#kb-empty")).to_be_visible(timeout=60000)
            page.reload()
            loc("#library-open").click()
            expect(loc("#kb-empty")).to_be_visible(timeout=60000)
        assert not errors, errors
        result = {
            "mode": options,
            "secondsImport": round(imported, 2),
            "secondsReopen": round(reopened, 2),
            "movedImport": True,
            "sha256": check,
            "deleted": True,
            "errors": errors,
        }
        print(result, flush=True)
        return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--library", required=True, type=Path)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(exist_ok=True, parents=True)
    with sync_playwright() as pw:
        result = [exercise(pw, args.library.resolve(), flag, out) for flag in [False, True]]
    (out / "report.json").write_text(json.dumps(result, indent=2), encoding="utf8")

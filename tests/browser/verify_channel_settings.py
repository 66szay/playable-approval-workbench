"""Exercise project-only OSupload settings on real temporary directories, offline."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from review_test_support import WORKBENCH, native_file_context
from verify_channel_packing import install_picker, setup_picker
from verify_channel_builds import USER, KEY

CONFIG = ".web-game-pack.local.json"
OLD = ".osupload.local.json"
MODE = ".osupload-mode"


def verify(pw, html, tmp):
    a, b = tmp / "review-channel", tmp / "review-package"
    ctx = native_file_context(pw, tmp / "profile", service_workers="block")
    try:
        errors = []
        page = ctx.new_page()
        page.set_default_timeout(12000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on(
            "request",
            lambda req: (
                errors.append("unexpected request")
                if req.url.startswith("https:")
                else None
            ),
        )
        install_picker(page)
        page.goto(html.as_uri())
        q = page.locator
        q('[data-pj="empty"]').click()
        setup_picker(page, tmp)
        (a / ".gitignore").write_bytes(b"bin/\r\n")
        login = {"mode": "login", "username": USER, "password": KEY}
        (a / OLD).write_text(json.dumps(login), encoding="utf8")
        (b / MODE).write_text("anonymous\n", encoding="utf8")
        q("[data-work=packages]").click()
        q("#ch-open").click()
        expect(q("#ch-library")).to_contain_text("内置预设", timeout=20000)

        def choose(root, mode):
            page.evaluate(
                "name=>testHandles['review-pack-project']=testHandles[name]", root.name
            )
            q("#ch-root").click()
            expect(q("#ch-setting")).to_contain_text(root.name, timeout=15000)
            expect(q("#ch-auth")).to_have_value(mode)
            expect(q("#ch-dest")).to_have_value("project")
            expect(q("#ch-username")).to_have_value("")
            expect(q("#ch-password")).to_have_value("")

        def save(mode):
            q("#ch-auth").select_option(mode)
            q("#ch-save-auth").click()
            expect(q("#ch-setting")).to_contain_text("已保存到", timeout=15000)

        choose(a, "login")
        assert not (a / OLD).exists()
        assert json.loads((a / CONFIG).read_bytes()) == login
        assert (a / ".gitignore").read_bytes().startswith(b"bin/\r\n")
        assert set((a / ".gitignore").read_text().splitlines()) == {
            "bin/",
            CONFIG,
            OLD,
            MODE,
        }
        choose(b, "anonymous")
        assert not (b / MODE).exists()
        assert json.loads((b / CONFIG).read_bytes()) == {"mode": "anonymous"}
        q("#ch-auth").select_option("login")
        q("#ch-username").fill("in:valid")
        q("#ch-password").fill(KEY)
        q("#ch-save-auth").click()
        expect(q("#ch-setting")).to_have_attribute("data-error", "true")
        assert json.loads((b / CONFIG).read_bytes()) == {"mode": "anonymous"}
        q("#ch-username").fill(USER)
        save("login")
        assert json.loads((b / CONFIG).read_bytes()) == login
        choose(a, "login")
        save("anonymous")
        assert json.loads((a / CONFIG).read_bytes()) == {"mode": "anonymous"}
        choose(b, "login")
        # A stale tab must not overwrite a change made by another process.
        (b / CONFIG).write_text('{"mode":"anonymous"}', encoding="utf8")
        q("#ch-save-auth").click()
        expect(q("#ch-setting")).to_contain_text("已被修改")
        assert json.loads((b / CONFIG).read_bytes()) == {"mode": "anonymous"}
        q("#ch-mode").select_option("raw")
        expect(q("#ch-auth")).to_have_value("")
        expect(q("#ch-dest")).to_have_value("package")
        assert KEY not in page.locator("body").inner_text()
        assert not errors, errors
        print(
            html.name,
            "migration, ignores, login, anonymous, isolation and conflict guards passed",
        )
    finally:
        ctx.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        for file in (WORKBENCH, WORKBENCH.with_name("playable-workbench-lite.html")):
            with TemporaryDirectory(dir=Path.cwd()) as tmp:
                verify(pw, file, Path(tmp))

import subprocess
import sys
from verify_projects import (
    ProjectBrowser,
    sync_playwright,
    WORKBENCH,
    LITE,
    visit,
    act,
    GAME,
    expect,
    json,
    assert_score,
    files,
    route_picker,
    zipfile,
)

with sync_playwright() as pw, ProjectBrowser(pw) as browser:
    for path in (WORKBENCH, LITE):
        ctx = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
        errors = []
        pg = visit(ctx, path, errors)
        pg.on(
            "console",
            lambda msg: print(msg.text[:140]) if msg.type == "error" else None,
        )
        act(pg, "new")
        pg.locator("#pj-name").fill("自动更新")
        act(pg, "create")
        root = ctx.projects / "自动更新"

        def open_versions():
            pg.locator("#pj-switch").click()
            expect(pg.locator("#pj-dialog")).to_be_visible(timeout=15000)

        def verify(count):
            doc = {"versions": []}
            for i in range(70):
                pg.wait_for_timeout(200)
                # The Chromium file writer may briefly hold an exclusive Windows
                # handle while atomically replacing the manifest. Keep the same deadline.
                try:
                    doc = json.loads((root / ".workbench/project.json").read_bytes())
                except PermissionError:
                    if i == 69:
                        raise
                    continue
                if (
                    len(doc["versions"]) == count
                    and f"#{count:04}" in pg.locator("#pj-base").inner_text()
                    and pg.locator("#game-frame").count()
                ):
                    expect(
                        pg.frame_locator("#game-frame").locator("#score")
                    ).to_have_text("0")
                    print(
                        path.name,
                        count,
                        pg.locator("#pj-base").inner_text(),
                        flush=True,
                    )
                    expect(pg.locator("#pj-dialog")).not_to_be_visible()
                    assert_score(pg, 2)
                    return
            raise AssertionError(
                (
                    errors,
                    pg.locator("#pj-state").text_content(),
                    pg.locator("#pj-message").text_content(),
                    len(doc["versions"]),
                )
            )

        def new_build(count, write, check=None):
            frame = pg.locator("#game-frame").element_handle()
            prior = pg.locator("#pj-base").text_content()
            write()
            update = pg.locator("#pj-update")
            expect(update).to_be_visible(timeout=20000)
            assert f"#{count:04}" in update.get_attribute("aria-label")
            assert frame.evaluate("el => el === document.getElementById('game-frame')")
            assert pg.locator("#pj-base").text_content() == prior
            expect(pg.frame_locator("#game-frame").locator("#score")).to_have_text("2")
            if check:
                check()
            update.click()
            verify(count)
            expect(update).to_be_hidden()

        expect(pg.locator("#pj-base")).to_contain_text("#0001 · 初始版本")
        expect(pg.frame_locator("#game-frame").locator(".brand-mark")).to_be_visible()
        expect(pg.locator("#pj-save")).to_be_enabled()
        expect(pg.locator("#pause-button")).to_be_enabled()
        (root / "index.html").write_bytes(GAME)
        verify(2)
        assert (root / "index.html").read_bytes() == GAME
        # First build replaces the starter. Further builds only register while
        # we play, even before any pause, drawing or text entry.
        new_build(3, lambda: (root / "index.html").write_bytes(GAME + b"<!--2-->"))
        # Channel results inside the project must never become new source builds.
        packaged = root / "打包结果" / "v001_html"
        packaged.mkdir(parents=True)
        (packaged / "channel.html").write_bytes(GAME + b"<!--channel-only-->")
        (root / "build").mkdir()
        # Stage shortcuts share the main game's bytes. Distributable copies and
        # links must not replace the playable as the newest project version.
        shortcuts = root / "build" / "stage-previews"
        shortcuts.mkdir()
        (shortcuts / "travel.stage.html").write_text("<a>travel</a>", encoding="utf-8")
        (root / "build" / "travel.standalone.html").write_bytes(GAME + b"<!--travel-->")
        (root / "copy.html").write_bytes(GAME)
        pg.locator("[data-work=packages]").click()
        pg.locator("#pkg-check").click()
        pg.locator("#pkg-scene-note").fill("包体有更新也要保留这份意见")

        def keep_form():
            expect(pg.locator("#pkg-approval")).to_be_visible()
            expect(pg.locator("#pkg-scene-note")).to_have_value("包体有更新也要保留这份意见")
            pg.keyboard.press("Escape")
            expect(pg.locator("#pkg-approval")).to_be_hidden()

        new_build(4, lambda: (root / "build" / "ai.html").write_bytes(GAME + b"<!--3-->"), keep_form)
        open_versions()
        act(pg, "settings")
        act(pg, "leave")
        (root / "four.html").write_bytes(GAME + b"<!--4-->")
        expect(pg.locator("#pj-dialog")).to_be_hidden()
        act(pg, "resume")
        verify(5)
        open_versions()
        act(pg, "add")
        files(
            pg,
            "#pj-files",
            {
                "name": "outside.html",
                "mimeType": "text/html",
                "buffer": GAME + b"<!--5-->",
            },
        )
        act(pg, "scan-next")
        act(pg, "confirm-scan")
        verify(6)
        source = ctx.projects / "外部源码"
        source.mkdir()
        (source / "existing.html").write_bytes(GAME + b"<!--6-->")
        open_versions()
        act(pg, "settings")
        pg.evaluate("window.awaitingDirectory=true")
        route_picker(ctx, pg, source)
        pg.evaluate("window.awaitingDirectory=false")
        act(pg, "link-builds")
        verify(7)
        open_versions()
        act(pg, "settings")
        act(pg, "leave")
        expect(pg.locator("#pj-dialog")).to_be_hidden()
        act(pg, "resume")
        verify(7)

        def write_archive():
            with zipfile.ZipFile(source / "ai.zip", "w") as z:
                z.writestr("index.html", GAME + b"<!--7-->")
                z.writestr("stage-previews/repair.stage.html", b"<a>repair</a>")

        if path == WORKBENCH:
            pg.locator("[data-work=review]").click()
        pg.locator("#brush-button").click()
        pg.locator("#note-text").fill("未完成输入")

        def keep_note():
            expect(pg.locator("#note-text")).to_have_value("未完成输入")
            pg.locator("#note-text").fill("")

        new_build(8, write_archive, keep_note)

        def register():
            # Register outside the watched roots, then mirror the same bytes
            # inside. A slow CLI startup must not race the directory watcher.
            output = ctx.projects / "script.html"
            output.write_bytes(GAME + b"<!--8-->")
            result = subprocess.run(
                [
                    sys.executable,
                    "-X",
                    "utf8",
                    "scripts/project_versions.py",
                    "--project",
                    str(root),
                    "register",
                    str(output),
                    "--title",
                    "脚本登记",
                    "--parent",
                    "current",
                ],
                capture_output=True,
            )
            assert result.returncode == 0, (result.stdout, result.stderr)
            (root / output.name).write_bytes(output.read_bytes())

        new_build(9, register)
        pg.locator("#co-tab").click()
        expect(pg.locator("#pj-base")).to_contain_text("#0009 · 脚本登记")
        expect(pg.locator("#co-latest, #co-play-latest")).to_have_count(0)
        expect(pg.locator("#co-messages .co-msg")).to_have_count(0)
        pg.locator("#restart-button").click()
        expect(pg.frame_locator("#game-frame").locator("#score")).to_have_text("0")
        pg.wait_for_timeout(5500)
        versions = json.loads((root / ".workbench/project.json").read_bytes())["versions"]
        assert len(versions) == 9 and versions[0]["kind"] == "starter"
        assert (root / "index.html").read_bytes() == GAME + b"<!--2-->"
        assert not errors, errors
        ctx.close()

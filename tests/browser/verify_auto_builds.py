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

        expect(pg.locator("#pj-save")).to_be_hidden()
        (root / "index.html").write_bytes(GAME)
        verify(1)
        (root / "index.html").write_bytes(GAME + b"<!--2-->")
        verify(2)
        # Channel results inside the project must never become new source builds.
        packaged = root / "打包结果" / "v001_html"
        packaged.mkdir(parents=True)
        (packaged / "channel.html").write_bytes(GAME + b"<!--channel-only-->")
        (root / "build").mkdir()
        (root / "build" / "ai.html").write_bytes(GAME + b"<!--3-->")
        (root / "copy.html").write_bytes(GAME)
        verify(3)
        pg.locator("#pj-switch").click()
        act(pg, "settings")
        act(pg, "leave")
        (root / "four.html").write_bytes(GAME + b"<!--4-->")
        act(pg, "resume")
        verify(4)
        pg.locator("#pj-switch").click()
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
        verify(5)
        source = ctx.projects / "外部源码"
        source.mkdir()
        (source / "existing.html").write_bytes(GAME + b"<!--6-->")
        pg.locator("#pj-switch").click()
        act(pg, "settings")
        pg.evaluate("window.awaitingDirectory=true")
        route_picker(ctx, pg, source)
        pg.evaluate("window.awaitingDirectory=false")
        act(pg, "link-builds")
        verify(6)
        pg.locator("#pj-switch").click()
        act(pg, "settings")
        act(pg, "leave")
        act(pg, "resume")
        with zipfile.ZipFile(source / "ai.zip", "w") as z:
            z.writestr("index.html", GAME + b"<!--7-->")
        verify(7)
        output = root / "script.html"
        output.write_bytes(GAME + b"<!--8-->")
        subprocess.run(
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
            check=True,
            capture_output=True,
        )
        verify(8)
        pg.wait_for_timeout(5500)
        assert (
            len(json.loads((root / ".workbench/project.json").read_bytes())["versions"])
            == 8
        )
        assert not errors, errors
        ctx.close()

"""Switch builds through offline project history without creating chat messages or shortcuts."""

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright
from review_test_support import ROOT, WORKBENCH
from verify_project_storage import cli
from verify_projects import LITE, ProjectBrowser, act, route_picker, visit


def digest(data):
    return hashlib.sha256(data).hexdigest()


def open_project(context, page, root):
    act(page, "open")
    page.evaluate("window.awaitingDirectory=true")
    route_picker(context, page, root)
    page.evaluate("window.awaitingDirectory=false")
    act(page, "disk")
    expect(page.locator("#pj-dialog")).to_be_hidden(timeout=30000)


def preview_version(page, version):
    page.locator("#pj-switch").click()
    page.locator(f'.pj-version[data-value="{version["id"]}"]').click()
    page.locator(f'[data-pj=preview][data-value="{version["packages"][0]["id"]}"]').click()
    expect(page.locator("#pj-dialog")).to_be_hidden(timeout=60000)
    expect(page.locator("#pj-base")).to_contain_text(f"#{version['seq']:04d}", timeout=60000)


def read_source(page, with_params):
    expect(page.locator("#pause-button")).to_be_enabled(timeout=60000)
    if with_params:
        page.locator("[data-work=params]").click()
        for _ in range(10):
            if page.locator("#params-export").is_enabled():
                break
            page.wait_for_timeout(1000)
            if page.locator("#params-refresh").is_enabled():
                page.locator("#params-refresh").click()
        expect(page.locator("#params-export")).to_be_enabled(timeout=10000)
    return page.evaluate(
        """async readParams => {
        let result;
        await window.exportPlayableSource(async ({ originalHTML, name, params }) => {
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(originalHTML));
            result = {
                name, sha256: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join(''),
                fields: (params?.descriptors || []).filter(d => !d.readonly && !d.hidden
                    && (!d.target?.injector || d.target.injector === 'head-script'))
                    .map(d => ({path: d.path, group: d.group, value: params.values[d.path]}))
            };
        }, {readParams});
        return result;
    }""",
        with_params,
    )


def drag_escort(page, result, out, label):
    """Read model state in the actual iframe, sending only a real pointer drag."""
    assert result["stages"] == ["breach", "repair", "weapon", "drone", "district"], result["stages"]
    assert result["scene"] == "完整作品"
    assert result["writableCount"] == 17 and len(result["groups"]) == 6
    handle = page.locator("#game-frame").element_handle()
    game = handle.content_frame()
    game.wait_for_function(
        """async () => {
            if (!window.cc && !window.CocosEngine) return false;
            const cc = window.cc ?? await window.System.import('cc');
            const run = cc.director?.getScene()?.getComponentInChildren('EscortRun');
            return !!(run?.model && run.visuals && run.guide);
        }""",
        timeout=60000,
    )
    read = """async () => {
        const cc = window.cc ?? await window.System.import('cc');
        const m = cc.director.getScene().getComponentInChildren('EscortRun').model;
        return {started:m.started, phase:m.phase, x:m.player.x, y:m.player.y,
            hp:m.hp, wood:m.wood, price:m.price, stage:window.__PLAYABLE_STAGE__};
    }"""
    before = game.evaluate(read)
    assert not before["started"] and not before.get("stage") and before["phase"] == 0
    assert (before["hp"], before["wood"], before["price"]) == (100, 160, 20)
    area = handle.bounding_box()
    x, y = area["x"] + area["width"] * 0.46, area["y"] + area["height"] * 0.60
    size = min(area["width"], area["height"])
    page.mouse.move(x, y)
    page.mouse.down()
    try:
        page.mouse.move(x + 0.09 * size, y - 0.12 * size, steps=6)
        game.wait_for_function(
            """async old => {
                const cc = window.cc ?? await window.System.import('cc');
                const m = cc.director.getScene().getComponentInChildren('EscortRun').model;
                return m.started && Math.hypot(m.player.x-old.x,m.player.y-old.y) > 0.15;
            }""",
            arg=before,
            timeout=20000,
        )
        after = game.evaluate(read)
        assert after["started"]
        result["drag"] = {"before": before, "after": after}
        if out:
            page.screenshot(path=out / (label + "-drag.png"))
    finally:
        page.mouse.up()


def project_copy(source, target):
    # Never grant the page a handle to the source directory. The workbench CLI
    # verifies every manifest object before creating its portable backup.
    backup = target.parent / "copy.playproj.zip"
    cli(source, "backup", backup)
    with ZipFile(backup) as z:
        assert digest(z.read("project.json")) == z.read("project.sha256").decode()
        z.extractall(target / ".workbench", [n for n in z.namelist() if n != "project.sha256"])
    profile = (source / "build.json").read_bytes()
    entry = Path(json.loads(profile)["entry"])
    assert not entry.is_absolute() and ".." not in entry.parts
    assert (source / entry).resolve().is_relative_to(source.resolve())
    raw = (source / entry).read_bytes()
    (target / "build.json").write_bytes(profile)
    (target / entry).parent.mkdir(exist_ok=True, parents=True)
    (target / entry).write_bytes(raw)
    return digest(raw)


def fixture(page, context, root):
    html = (ROOT / "src/skills/playable-parameter-shell/assets/supply.html").read_bytes()
    entry = root / "index.html"
    cli(root, "init", "--name", "补给站")
    entry.write_bytes(html)
    cli(root, "register", entry, "--parent", "root", "--title", "每次领取 2 个")
    entry.write_bytes(html.replace(b"default: 2,", b"default: 5,"))
    cli(root, "register", entry, "--parent", "current", "--title", "每次领取 5 个")
    open_project(context, page, root)
    expect(page.locator("#pj-base")).to_contain_text("#0002", timeout=12000)
    return digest(entry.read_bytes())


def verify(args, browser, edition):
    context = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
    errors = []
    page = visit(context, edition, errors)
    page.set_default_timeout(60000)
    root = context.projects / "试玩镜像"
    if args.project:
        target = project_copy(args.project, root)
        open_project(context, page, root)
    else:
        target = fixture(page, context, root)
    doc = cli(root, "status")
    first, latest = doc["versions"][0], doc["versions"][-1]
    assert latest["seq"] >= 2 and latest["packages"][0]["sha256"] == target
    preview_version(page, first)
    previous = read_source(page, False)
    assert previous["sha256"] == first["packages"][0]["sha256"] != target
    if not args.project:
        page.locator("[data-work=params]").click()
        amount = page.locator('.param-item[data-path="supply.perClaim"] input[type=number]')
        amount.fill("8")
        amount.press("Tab")
        expect(page.locator("#params-status")).to_contain_text("已应用")

    page.locator("#co-tab").click()
    expect(page.locator("#co-latest, #co-play-latest")).to_have_count(0)
    expect(page.locator("#co-messages .co-msg")).to_have_count(0)
    label = "full" if edition.name == WORKBENCH.name else "lite"
    if args.out:
        page.screenshot(path=args.out / (label + "-before.png"))
    previous_frame = page.locator("#game-frame").element_handle()
    preview_version(page, latest)
    previous_frame.wait_for_element_state("hidden", timeout=60000)
    if args.escort:
        game = page.locator("#game-frame").element_handle().content_frame()
        game.wait_for_function(
            """async () => {
                if (!window.cc && !window.CocosEngine) return false;
                const cc = window.cc ?? await window.System.import('cc');
                const run = cc.director?.getScene()?.getComponentInChildren('EscortRun');
                return !!(run?.model && run.visuals && run.guide);
            }""",
            timeout=60000,
        )
        print(label, "game ready", flush=True)
        if args.out:
            page.wait_for_timeout(1200)
            page.screenshot(path=args.out / (label + "-opened.png"))
    result = read_source(page, True)
    assert result["sha256"] == target
    result["groups"] = dict(Counter(f["group"] for f in result["fields"]))
    result["writableCount"] = len(result["fields"])
    if args.out:
        page.screenshot(path=args.out / (label + "-params.png"))
    if args.audit:
        audit = json.loads(args.audit.read_bytes())
        assert audit["ok"] and audit["sha256"] == target

        def fields(rows):
            return {f["path"]: (f["group"], f["value"]) for f in rows}

        assert fields(result["fields"]) == fields(audit["fields"])
        assert audit["writableCount"] == result["writableCount"] and audit["groups"] == result["groups"]
    if not args.project:
        frame = page.frame_locator("#game-frame")
        frame.locator("#collect").click()
        expect(frame.locator("#total")).to_have_text("5")
        page.locator("#restart-button").click()
        expect(frame.locator("#total")).to_have_text("0")
        after = json.loads((root / ".workbench/project.json").read_bytes())
        assert any(d["packageId"] == first["packages"][0]["id"] for d in after["drafts"])

    page.locator("#co-tab").click()
    expect(page.locator("#co-messages .co-msg")).to_have_count(0)
    result["scene"] = page.locator("#scene-label").inner_text()
    page.locator("#scene-switch").click()
    result["stages"] = page.locator("#stage-list [data-stage]").evaluate_all(
        "rows => rows.map(b => b.dataset.stage)"
    )
    page.locator("#scene-switch").click()
    if args.out:
        page.wait_for_timeout(2200 if args.escort else 1200)
        page.screenshot(path=args.out / (label + "-opened.png"))
    if args.escort:
        drag_escort(page, result, args.out, label)
    after = cli(root, "status")
    assert after["current"] == latest["packages"][0]["id"] and after["versions"] == doc["versions"]
    assert not errors, errors
    result.update(
        edition=label,
        workbench=digest(edition.read_bytes()),
        offline=True,
        mirrored=bool(args.project),
        previous=previous["sha256"],
        projectId=doc["id"],
        seq=latest["seq"],
        packageId=after["current"],
    )
    if args.out:
        (args.out / (label + ".json")).write_text(
            json.dumps(result, ensure_ascii=False, indent=2), encoding="utf8"
        )
    print("PASS", label, latest["seq"], target, len(result["fields"]), "writable fields", flush=True)
    context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--project", type=Path, help="Verify a read-only source via a temporary workbench mirror"
    )
    parser.add_argument("--audit", type=Path, help="Compare the loaded fields to a workbench_params.py audit")
    parser.add_argument(
        "--escort", action="store_true", help="Verify D2 stages, initial state and player drag"
    )
    parser.add_argument("--out", type=Path)
    parser.add_argument("--workbench", type=Path, action="append")
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright, ProjectBrowser(playwright) as projects:
        for path in args.workbench or (WORKBENCH, LITE):
            verify(args, projects, path.resolve())

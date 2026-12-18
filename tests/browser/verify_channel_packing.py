"""Keep the entire test offline, including the game, storage and forwarding API."""

import argparse
import json
from collections import Counter
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import unquote

from playwright.sync_api import expect, sync_playwright
from review_test_support import APPROVAL_DEMO, WORKBENCH, native_file_context
from verify_channel_builds import JOBS, KEY, archive, parse_form


def write_preset(root, key, channels):
    path = root / "review-presets" / "presets" / key
    path.mkdir(parents=True, exist_ok=True)
    config = {
        "packageName": "旧名字",
        "selectedChannels": channels,
        "storeLinks": {
            "groups": [
                {
                    "language": "",
                    "iosLink": "https://example.invalid/ios",
                    "androidLink": "https://example.invalid/android",
                },
                {"language": "en-US", "iosLink": "https://example.invalid/en"},
            ]
        },
    }
    preset = {
        "id": key,
        "engine": "html",
        "name": "演示项目-" + key,
        "schemaVersion": 1,
        "config": config,
        "assets": {"storeLinkLogos": [None, {"file": "logo-1.png", "name": "demo.png"}]},
    }
    (path / "preset.json").write_text(json.dumps(preset), encoding="utf8")
    (path / "logo-1.png").write_bytes(b"fixture-logo")


def install_picker(p):
    # Capture the fixture directory handles before the project drop target sees them.
    p.add_init_script("""(()=>{
      const refs = window.testHandles = {};
      window.showDirectoryPicker = async ({mode,id}) => {
        if(mode !== (id.endsWith('presets')?'read':'readwrite'))throw Error('wrong mode');
        return refs[id];
      };
      const receive=async e=>{
        e.preventDefault(); e.stopImmediatePropagation();
        if(e.type==='drop'){
          const dir=await e.dataTransfer.items[0].getAsFileSystemHandle();
          refs[dir.name]=dir;
        }
      };
      for(const type of ['dragenter','dragover','drop'])window.addEventListener(type,receive,true);
    })()""")


def setup_picker(p, root):
    cdp = p.context.new_cdp_session(p)
    for name in ("review-presets", "review-channel", "review-package"):
        folder = root / name
        folder.mkdir(exist_ok=True)
        for action in ("dragEnter", "dragOver", "drop"):
            cdp.send(
                "Input.dispatchDragEvent",
                {
                    "type": action,
                    "x": 16,
                    "y": 15,
                    "data": {"items": [], "files": [str(folder)], "dragOperationsMask": 1},
                },
            )
        p.wait_for_function("id=>window.testHandles[id]?.kind==='directory'", arg=name)
    cdp.detach()


def exercise(pw, workbench, out):
    calls, forms, errors = [], [], []
    first = b"<!doctype html><title>first</title>"
    zipped = archive({"index.html": first})
    targets = {"first.html": first, "second.zip": zipped}
    counters = Counter()
    hold = False

    def router(route):
        req = route.request
        if req.url == "https://lsupload.iepose.cn/health":
            assert req.method in ["GET", "OPTIONS"] and "x-api-key" not in req.headers
            return route.fulfill(
                json={"forward": {"enabled": True}},
                headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*"},
            )
        if not req.url.startswith(JOBS):
            errors.append("unexpected outbound request")
            return route.abort()
        headers = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        }
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        path = unquote(req.url[len(JOBS) :])
        assert KEY not in req.url and req.headers.get("x-api-key") == KEY
        calls.append((req.method, path))
        counters[path] += 1
        if req.method == "POST":
            assert not path
            fields = parse_form(req)
            forms.append(fields)
            assert b"never-send-this" not in req.post_data_buffer
            assert fields["forwardPassword"] == KEY.encode()
            assert fields["storeLinkLogo_1"] == b"fixture-logo" and "storeLinkLogo_0" not in fields
            assert fields["iosLink"] == b"https://example.invalid/ios"
            return route.fulfill(json={"id": "job-" + str(len(forms)), "status": "queued"}, headers=headers)
        if "/files/" in path:
            name = path.split("/")[-1]
            if path == "/job-1/files/second.zip" and counters[path] == 1:
                return route.fulfill(body=b"broken", headers=headers)
            if path == "/job-5/files/second.zip" and counters[path] <= 3:
                return route.fulfill(status=429, headers=headers)
            return route.fulfill(body=targets[name], headers=headers)
        if path.endswith("/archive"):
            return route.fulfill(body=archive(targets), headers=headers)
        data = {
            "id": path[1:],
            "status": "done",
            "outputs": [{"name": k, "size": len(v)} for k, v in targets.items()],
        }
        if hold:
            data.update(status="queued", queuePosition=2)
        return route.fulfill(json=data, headers=headers)

    with TemporaryDirectory(dir=Path.cwd()) as tmp:
        root = Path(tmp)
        write_preset(root, "global", ["appLovin", "facebook_split"])
        write_preset(root, "single", ["google"])
        (root / "review-presets/private.txt").write_text("never-send-this")
        ctx = native_file_context(
            pw,
            root / "profile",
            service_workers="block",
            viewport={"width": 1440, "height": 900},
        )
        try:
            ctx.route("https://**/*", router)
            p = ctx.new_page()
            p.set_default_timeout(9000)
            p.on("pageerror", lambda e: errors.append(str(e)))
            install_picker(p)
            p.goto(workbench.as_uri())
            q = p.locator
            q('[data-pj="empty"]').click()
            setup_picker(p, root)
            q("#file-input").set_input_files(APPROVAL_DEMO)
            q("[data-work=params]").click()
            field = q('[data-path="reward.points"] input[type=number]').first
            expect(field).to_be_attached()
            if not field.is_visible():
                q('details:has([data-path="reward.points"]) summary').first.click()
            field.fill("7")
            field.press("Tab")
            with p.expect_download() as exported_file:
                q("#export-game").click()
            exported = exported_file.value.path().read_bytes()
            assert exported != APPROVAL_DEMO.read_bytes()
            q("[data-work=packages]").click()
            q("#pkg-name").fill("基准别名")
            q("#ch-open").click()
            q("#ch-folder").click()
            q("#ch-preset").select_option("single")
            expect(q("#ch-preview")).to_contain_text("基准别名.zip")
            q("#ch-name").fill("不能/保存")
            expect(q("#ch-submit")).to_be_disabled()
            q("#ch-name").fill("调节测试-A")
            q("#ch-preset").select_option("global")
            expect(q("#ch-channels span")).to_have_count(2)
            expect(q("#ch-name")).to_have_value("调节测试-A")
            q("#ch-dest").select_option("channel")
            expect(q("#ch-submit")).to_be_disabled()
            q("#ch-pick").click()
            expect(q("#ch-preview")).to_contain_text("review-channel / 调节测试-A /")
            if out:
                p.screenshot(path=out / (workbench.stem + "-settings.png"))
            p.set_viewport_size({"width": 375, "height": 800})
            assert q("#ch-dialog").evaluate("el=>el.scrollWidth<=el.clientWidth+1")
            p.set_viewport_size({"width": 1440, "height": 900})
            q("#ch-submit").click()
            expect(q("#ch-message")).to_contain_text("密钥")
            q("#ch-key").fill(KEY)
            q("#ch-health").click()
            expect(q("#ch-health-status")).to_contain_text("服务可连接")
            write_preset(root, "global", ["appLovin", "google"])
            q("#ch-submit").click()
            expect(q("#ch-message")).to_contain_text("已改变")
            assert not calls
            q("#ch-submit").click()
            # Native writes can outlive the default 5 s assertion window on Windows.
            expect(q(".ch-job")).to_have_attribute("data-state", "partial", timeout=15000)
            assert forms[0]["file"] == exported
            assert json.loads(forms[0]["channels"]) == ["appLovin", "google"]
            assert forms[0]["packageName"].decode() == "调节测试-A"
            assert KEY not in q(".ch-job").inner_text()
            expect(q("#ch-stop")).to_be_hidden()
            assert len(forms) == 1
            # An extra ZIP is not evidence that the missing directory file was saved.
            with p.expect_download() as extra:
                q(".ch-job").get_by_role("button", name="下载 ZIP").click()
            extra_hash = sha256(extra.value.path().read_bytes()).hexdigest()
            expect(q("#ch-stop")).to_be_hidden()
            expect(q(".ch-job")).to_have_attribute("data-state", "partial")
            expect(q(".ch-job").get_by_role("button", name="补下载")).to_be_enabled()
            assert counters["/job-1/archive"] == 1 and len(forms) == 1
            # Resume from an actual new page load, without credentials or any game stored in history.
            p.reload()
            q('[data-pj="empty"]').click()
            setup_picker(p, root)
            q("#file-input").set_input_files(APPROVAL_DEMO)
            q("[data-work=packages]").click()
            q("#ch-open").click()
            expect(q("#ch-key")).to_have_value("")
            expect(q("#ch-name")).to_have_value("调节测试-A")
            expect(q("#ch-preset")).to_have_value("global")
            expect(q("#ch-dest")).to_have_value("channel")
            q("#ch-key").fill(KEY)
            q(".ch-job").get_by_role("button", name="补下载").click()
            expect(q(".ch-job")).to_have_attribute("data-state", "saved", timeout=15000)
            assert len(forms) == 1 and counters["/job-1/files/first.html"] == 1
            assert counters["/job-1/files/second.zip"] == 2

            def saved(folder):
                return {f.name: sha256(f.read_bytes()).hexdigest() for f in (root / folder).iterdir()}

            actual = saved("review-channel/调节测试-A")
            assert actual == {name: sha256(data).hexdigest() for name, data in targets.items()}
            q(".ch-job summary").click()
            with p.expect_download() as log:
                q(".ch-job").get_by_text("导出任务记录").click()
            record = json.loads(log.value.path().read_bytes())
            assert KEY not in str(record) and "forwardPassword" not in str(record)
            assert record["sourceHash"] == sha256(exported).hexdigest()
            assert record["archive"]["sha256"] == extra_hash
            if out:
                p.screenshot(path=out / (workbench.stem + "-saved.png"))
            q("#ch-close").click()
            # Reload restores only the channel binding and job, so edit the reimported base again.
            q("[data-work=params]").click()
            expect(field).to_be_attached()
            if not field.is_visible():
                q('details:has([data-path="reward.points"]) summary').first.click()
            field.fill("7")
            field.press("Tab")
            q("[data-work=packages]").click()
            q("#pkg-files").set_input_files(
                {"name": "第二份.html", "mimeType": "text/html", "buffer": APPROVAL_DEMO.read_bytes() + b"\n"}
            )
            expect(q("#pkg-count")).to_have_text("2 个")
            q("#pkg-strict").check()
            q("#ch-open").click()
            q("#ch-mode").select_option("batch")
            q("#ch-preset").select_option("global")
            q("#ch-name").fill("批量-{序号}")
            q("#ch-dest").select_option("package")
            q("#ch-pick").click()
            expect(q("#ch-preview")).to_contain_text("review-package / 批量-02")
            q("#ch-submit").click()
            # Two probes, uploads and native directory commits run in series.
            expect(q(".ch-job[data-state=saved]")).to_have_count(3, timeout=25000)
            assert [f["packageName"].decode() for f in forms[1:]] == ["批量-01", "批量-02"]
            for form in forms[1:]:
                page = ctx.new_page()
                page.set_content(form["file"].decode())
                page.locator("#collect").click()
                expect(page.locator("#score")).to_have_text("7")
                page.close()
            assert actual == saved("review-package/批量-02")
            # Repeating the same batch prompts, and a dismissal causes no new POST.
            p.once("dialog", lambda d: d.dismiss())
            q("#ch-submit").click()
            expect(q("#ch-message")).to_contain_text("已取消")
            assert len(forms) == 3
            q("#ch-mode").select_option("html")
            expect(q("#ch-preset")).to_have_value("global")
            q("#ch-name").fill("队列等待")
            hold = True
            q("#ch-submit").click()
            expect(q(".ch-job").first).to_contain_text("第 2 位")
            can_leave = "() => window.dispatchEvent(new Event('beforeunload', {cancelable: true}))"
            assert not p.evaluate(can_leave), "leaving the page would interrupt the active channel queue"
            q("#ch-stop").click()
            expect(q(".ch-job").first).to_have_attribute("data-state", "paused")
            expect(q("#ch-stop")).to_be_hidden()
            assert p.evaluate(can_leave)
            hold = False
            q(".ch-job").first.get_by_role("button", name="继续查询").click()
            expect(q(".ch-job").first).to_have_attribute("data-state", "saved", timeout=15000)
            assert len(forms) == 4 and counters["/job-4"] == 2
            # Throttling a download must stop the next submission, even after client retries.
            q("#ch-mode").select_option("batch")
            expect(q("#ch-preset")).to_have_value("global")
            q("#ch-name").fill("限流-{序号}")
            q("#ch-submit").click()
            expect(q("#ch-message")).to_contain_text("其余 1 项未提交", timeout=25000)
            expect(q(".ch-job").first).to_have_attribute("data-state", "partial")
            assert len(forms) == 5 and counters["/job-5/files/second.zip"] == 3
            q(".ch-job").first.get_by_role("button", name="补下载").click()
            expect(q(".ch-job").first).to_have_attribute("data-state", "saved", timeout=15000)
            assert len(forms) == 5 and counters["/job-5/files/first.html"] == 1
            assert counters["/job-5/files/second.zip"] == 4
            assert not errors, errors
            print(workbench.name, "preset, adjusted HTML, folder, ZIP, reload, resume, batch, stop, rate limit passed")
        finally:
            ctx.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        for workbench in [WORKBENCH, WORKBENCH.with_name("playable-workbench-lite.html")]:
            exercise(pw, workbench, args.out)

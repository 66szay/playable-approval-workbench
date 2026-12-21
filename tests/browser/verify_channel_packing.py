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
from verify_channel_builds import AUTHORIZATION, JOBS, KEY, USER, archive, parse_form


def write_preset(root, key, channels):
    path = root / "review-presets"
    path.mkdir(parents=True, exist_ok=True)
    preset = {
        "format": "osupload-forward-preset",
        "schemaVersion": 3,
        "id": key,
        "engine": "universal",
        "name": "演示项目-" + key,
        "packageName": "旧名字",
        "channels": channels,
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
    raw = (json.dumps(preset, ensure_ascii=False, indent=2) + "\r\n").encode("utf-8-sig")
    (path / f"{key}_打包预设.json").write_bytes(raw)
    return raw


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


def insert_legacy_job(page, record):
    # Emulate a pre-migration task that stopped after one single-file download.
    old = {
        key: record[key]
        for key in ("time", "sourceName", "sourceHash", "presetId", "presetHash", "presetName", "channels")
    }
    old.update(
        state="partial",
        id="legacy",
        localId="legacy",
        engine="cocos",
        packageName="旧包",
        files=[
            {"name": "first.html", "path": "review-channel/旧包/first.html", "size": 8},
            {"name": "second.zip", "error": "未下载"},
        ],
    )
    stored = page.evaluate(
        """job => new Promise((resolve, reject) => {
          const request = indexedDB.open('playable-workbench-data-v1');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result, tx = db.transaction('settings', 'readwrite');
            const settings = tx.objectStore('settings');
            settings.put(job, 'forward-task-v1-legacy');
            const rows = settings.getAll();
            tx.onabort = () => reject(tx.error);
            tx.oncomplete = () => {db.close(); resolve(JSON.stringify(rows.result));};
          };
        })""",
        old,
    )
    assert all(s not in stored for s in (USER, KEY, AUTHORIZATION, "forwardPassword"))


def exercise(pw, workbench, out):
    calls, forms, errors = [], [], []
    first = b"<!doctype html><title>first</title>"
    zipped = archive({"index.html": first})
    targets = {"first.html": first, "second.zip": zipped}
    bundle = archive(targets)
    counters = Counter()
    hold = False

    def router(route):
        req = route.request
        if not req.url.startswith(JOBS):
            errors.append("unexpected outbound request")
            return route.abort()
        headers = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        }
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        path = unquote(req.url[len(JOBS) :])
        headers_sent = req.all_headers()
        assert not {"cookie", "x-api-key", "x-forward-web"} & headers_sent.keys()
        assert headers_sent.get("authorization") == (
            AUTHORIZATION if req.method == "POST" and not forms else None
        )
        assert all(s not in unquote(req.url) for s in (USER, KEY, AUTHORIZATION))
        calls.append((req.method, path))
        counters[path] += 1
        if req.method == "POST":
            assert not path
            fields = parse_form(req)
            forms.append(fields)
            for private in ("never-send-this", USER, KEY, AUTHORIZATION):
                assert private.encode() not in req.post_data_buffer
            assert set(fields) == {"engine", "file", "preset"}
            assert fields["engine"] == b"html"
            return route.fulfill(status=202, json={"id": "job-" + str(len(forms))}, headers=headers)
        assert req.method == "GET" and "/files/" not in path
        if path.endswith("/archive"):
            if path == "/job-1/archive" and counters[path] == 1:
                return route.fulfill(body=archive({"../unsafe.html": first}), headers=headers)
            if path == "/job-5/archive" and counters[path] == 1:
                return route.fulfill(status=429, headers=headers)
            return route.fulfill(body=bundle, headers=headers, content_type="application/zip")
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
        results = root / "review-channel/打包结果"
        (results / "v013_unity").mkdir(parents=True)
        (results / "v014_html").write_bytes(b"never-overwrite")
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
            expect(q("#ch-preview")).to_contain_text("review-channel / 打包结果 /")
            if out:
                p.screenshot(path=out / (workbench.stem + "-settings.png"))
            p.set_viewport_size({"width": 375, "height": 800})
            assert q("#ch-dialog").evaluate("el=>el.scrollWidth<=el.clientWidth+1")
            p.set_viewport_size({"width": 1440, "height": 900})
            expect(q("#ch-auth")).to_have_value("")
            q("#ch-submit").click()
            expect(q("#ch-message")).to_contain_text("请选择登录或匿名")
            q("#ch-auth").select_option("login")
            q("#ch-username").fill(USER)
            q("#ch-password").fill(KEY)
            raw = write_preset(root, "global", ["appLovin", "google"])
            q("#ch-submit").click()
            expect(q("#ch-message")).to_contain_text("已改变")
            assert not calls
            q("#ch-submit").click()
            # Native writes can outlive the default 5 s assertion window on Windows.
            expect(q(".ch-job")).to_have_attribute("data-state", "partial", timeout=15000)
            assert forms == [{"engine": b"html", "file": exported, "preset": raw}]
            assert all(s not in q(".ch-job").text_content() for s in (USER, KEY, AUTHORIZATION))
            assert not (root / "review-channel/unsafe.html").exists()
            assert not (results / "v015_html").exists()
            expect(q("#ch-stop")).to_be_hidden()
            assert len(forms) == 1
            # An extra ZIP is not evidence that the missing directory file was saved.
            with p.expect_download() as extra:
                q(".ch-job").get_by_role("button", name="下载 ZIP").click()
            assert extra.value.path().read_bytes() == bundle
            assert extra.value.suggested_filename == "调节测试-A.zip"
            expect(q("#ch-stop")).to_be_hidden()
            expect(q(".ch-job")).to_have_attribute("data-state", "partial")
            expect(q(".ch-job").get_by_role("button", name="补下载")).to_be_enabled()
            assert counters["/job-1/archive"] == 2 and len(forms) == 1
            # Resume from an actual new page load, without credentials or any game stored in history.
            p.reload()
            q('[data-pj="empty"]').click()
            setup_picker(p, root)
            q("#file-input").set_input_files(APPROVAL_DEMO)
            q("[data-work=packages]").click()
            q("#ch-open").click()
            expect(q("#ch-password")).to_have_value("")
            expect(q("#ch-username")).to_have_value("")
            expect(q("#ch-name")).to_have_value("调节测试-A")
            expect(q("#ch-preset")).to_have_value("global")
            expect(q("#ch-dest")).to_have_value("channel")
            q(".ch-job").get_by_role("button", name="补下载").click()
            expect(q(".ch-job")).to_have_attribute("data-state", "saved", timeout=15000)
            assert len(forms) == 1 and counters["/job-1"] == 1
            assert counters["/job-1/archive"] == 3

            def saved(folder):
                return {f.name: f.read_bytes() for f in (root / folder).iterdir()}

            assert saved("review-channel/打包结果/v015_html") == targets
            assert (results / "v014_html").read_bytes() == b"never-overwrite"
            expect(q(".ch-job")).to_contain_text("2 份产物")
            q(".ch-job summary").click()
            with p.expect_download() as log:
                q(".ch-job").get_by_text("导出任务记录").click()
            record = json.loads(log.value.path().read_bytes())
            assert all(s not in str(record) for s in (USER, KEY, AUTHORIZATION, "forwardPassword"))
            assert record["sourceHash"] == sha256(exported).hexdigest()
            assert record["presetHash"] == sha256(raw).hexdigest()
            assert record["archive"] == {"name": "调节测试-A.zip", "size": len(bundle)}
            assert record["outputCount"] == 2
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
            expect(q("#ch-preview")).to_contain_text("review-package / 打包结果 /")
            q("#ch-auth").select_option("anonymous")
            # The adjusted first source may be byte-identical to the earlier single submission.
            allow_repack = True
            p.on("dialog", lambda d: d.accept() if allow_repack else d.dismiss())
            q("#ch-submit").click()
            # Two probes, uploads and native directory commits run in series.
            expect(q(".ch-job[data-state=saved]")).to_have_count(3, timeout=25000)
            assert len(forms) == 3
            assert {"批量-01", "批量-02"} <= set(q(".ch-job strong").all_text_contents())
            for form in forms[1:]:
                assert form["preset"] == raw
                page = ctx.new_page()
                page.set_content(form["file"].decode())
                page.locator("#collect").click()
                expect(page.locator("#score")).to_have_text("7")
                page.close()
            assert saved("review-package/打包结果/v001_html") == targets
            assert saved("review-package/打包结果/v002_html") == targets
            # Repeating the same batch prompts, and a dismissal causes no new POST.
            allow_repack = False
            q("#ch-submit").click()
            expect(q("#ch-message")).to_contain_text("已取消")
            assert len(forms) == 3
            allow_repack = True
            q("#ch-mode").select_option("html")
            expect(q("#ch-preset")).to_have_value("global")
            q("#ch-auth").select_option("anonymous")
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
            assert saved("review-channel/打包结果/v016_html") == targets
            # Throttling the archive must stop the next submission with no automatic retry.
            q("#ch-mode").select_option("batch")
            expect(q("#ch-preset")).to_have_value("global")
            q("#ch-auth").select_option("anonymous")
            q("#ch-name").fill("限流-{序号}")
            q("#ch-submit").click()
            expect(q("#ch-message")).to_contain_text("其余 1 项未提交", timeout=25000)
            expect(q(".ch-job").first).to_have_attribute("data-state", "partial")
            assert len(forms) == 5 and counters["/job-5/archive"] == 1
            q(".ch-job").first.get_by_role("button", name="补下载").click()
            expect(q(".ch-job").first).to_have_attribute("data-state", "saved", timeout=15000)
            assert len(forms) == 5 and counters["/job-5"] == 1
            assert counters["/job-5/archive"] == 2
            assert saved("review-package/打包结果/v003_html") == targets
            for n in [2, 3, 4]:
                assert counters[f"/job-{n}/archive"] == 1
            expect(q("#ch-stop")).to_be_hidden()
            q("#ch-close").click()
            old = root / "review-channel/旧包/first.html"
            old.parent.mkdir()
            old.write_bytes(b"original")
            insert_legacy_job(p, record)
            q("#ch-open").click()
            legacy = q('.ch-job[data-job="legacy"]')
            expect(legacy).to_have_attribute("data-state", "partial")
            q("#ch-dest").select_option("channel")
            legacy.get_by_role("button", name="补下载").click()
            expect(legacy).to_have_attribute("data-state", "saved", timeout=15000)
            assert saved("review-channel/打包结果/v017_cocos") == targets
            assert old.read_bytes() == b"original"
            assert len(forms) == 5 and calls[-1] == ("GET", "/legacy/archive")
            assert counters["/legacy/archive"] == 1 and counters["/legacy"] == 0
            assert not errors, errors
            print(
                workbench.name,
                "adjusted HTML, versioned ZIP, reload, resume, batch, rate limit and legacy passed",
            )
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

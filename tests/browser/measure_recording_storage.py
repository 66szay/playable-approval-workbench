"""Opt-in wall-clock test of offline recording in a disposable Chrome profile."""

import argparse
import hashlib
import json
import re
import tempfile
import time
from collections import Counter
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
HTML = ROOT / "distribution" / "playable-workbench.html"
GAME = b"""<!doctype html><style>body{margin:0}canvas{width:100%;height:100%;display:block}</style>
<canvas width="360" height="640"></canvas><script>
const g = document.querySelector('canvas').getContext('2d');
function draw(t) {
  g.fillStyle='#16354e'; g.fillRect(0,0,360,640);
  for(let i=0;i<8;i++){
    g.fillStyle=i%2 ? '#fbb642' : '#64d5cf';
    g.fillRect(150+Math.round(103*Math.sin(t/680+i)),40+i*70,60,42);
  }
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);
</script>"""

# Keep only counters, never a second copy of the JPEGs or object indexes.
PROBE = """() => {
  if (window !== top) return;
  const stats = window.storageTest = {received:0, jpegBytes:0, indexed:0, writes:{}};
  addEventListener('message', ({source,data})=>{
    if (data?.type!=='recordedFrame' || source!==document.querySelector('#game-frame')?.contentWindow) return;
    stats.received++; stats.jpegBytes+=data.payload.blob?.size||0;
    if (data.payload.objectData) stats.indexed++;
  });
  for(const [proto,method] of [[Storage,'setItem'], [IDBObjectStore,'put'], [IDBObjectStore,'add'],
      [window.FileSystemFileHandle,'createWritable'],[window.Cache,'put']]){
    if(!proto?.prototype[method]) continue;
    const original=proto.prototype[method];
    proto.prototype[method]=function(...args){
      let key=proto.name+'.'+method;
      if(proto===Storage) key+='.'+args[0];
      if(proto===IDBObjectStore) key+='.'+this.name;
      stats.writes[key]=(stats.writes[key]||0)+1;
      return Reflect.apply(original,this,args);
    };
  }
}"""

READ = """async () => {
  const slider = document.querySelector('#timeline-seek');
  const state = document.querySelector('#timeline-record');
  const utf8 = value => new TextEncoder().encode(value).length;
  const draft = localStorage.getItem('playable-review.workspace.v1') || '';
  const local = Object.fromEntries(Object.keys(localStorage).map(k=>[k,utf8(localStorage.getItem(k))]));
  let estimate, stores;
  try {estimate=await navigator.storage.estimate()} catch(e){estimate={error:e.name}}
  try {stores=await indexedDB.databases()} catch(e){stores={error:e.name}}
  return {title:state.title, status:state.textContent.trim(), startMs:+slider.min, endMs:+slider.max,
    stateMiB:+state.dataset.stateBytes/1048576,indexMiB:+state.dataset.indexBytes/1048576,
    retainedFrames:+state.dataset.points,
    draftUtf8Bytes:utf8(draft), draftContainsRecording:/data:image|objectData|replayTrace|recordedFrame/.test(draft),
    localStorageValueUtf8Bytes:local, estimate, databases:stores, ...window.storageTest};
}"""


def profile_snapshot(root):
    groups, files = Counter(), {}
    skipped = 0
    for file in root.rglob("*"):
        try:
            if not file.is_file():
                continue
            size = file.stat().st_size
        except OSError:
            skipped += 1
            continue
        name = file.relative_to(root).as_posix()
        parts = name.split("/")
        group = "/".join(parts[:2]) if parts[0] == "Default" else parts[0]
        groups[group] += size
        files[name] = size
    return {
        "logicalBytes": sum(groups.values()),
        "files": len(files),
        "inaccessible": skipped,
        "groups": dict(groups.most_common(12)),
        "siteDataGroups": {
            k: v
            for k, v in groups.items()
            if k
            in {
                "Default/Local Storage",
                "Default/IndexedDB",
                "Default/File System",
                "Default/blob_storage",
                "Default/Session Storage",
                "Default/Service Worker",
            }
        },
        "largestFiles": dict(Counter(files).most_common(6)),
    }


def measure(duration, images=False):
    report = {
        "workbench": HTML.name,
        "sha256": hashlib.sha256(HTML.read_bytes()).hexdigest(),
        "secondsRequested": duration,
        "mode": "images" if images else "state",
        "offline": True,
        "profile": "temporary, isolated",
        "fixture": "360x640 Canvas 2D, eight moving rectangles, no user input or annotations",
        "units": "profile file lengths in bytes, localStorage values in UTF-8 bytes, title rounded in MiB",
        "samples": [],
        "downloads": [],
        "errors": [],
    }
    with tempfile.TemporaryDirectory(prefix="workbench-storage-") as tmp, sync_playwright() as pw:
        profile, downloads = Path(tmp) / "profile", Path(tmp) / "downloads"
        context = pw.chromium.launch_persistent_context(
            user_data_dir=profile,
            channel="chrome",
            headless=True,
            offline=True,
            viewport={"width": 1440, "height": 900},
            downloads_path=downloads,
            args=["--disable-background-networking"],
        )
        try:
            page = context.pages[0]
            page.on("download", lambda item: report["downloads"].append(item.suggested_filename))
            page.on("pageerror", lambda error: report["errors"].append(str(error)))
            page.add_init_script("(" + PROBE + ")()")
            page.goto(HTML.as_uri() + ("#image-replay" if images else ""))
            page.wait_for_selector("#file-input", state="attached")
            page.wait_for_timeout(1000)
            report["browser"] = page.evaluate("navigator.userAgent")
            report["beforeImport"] = {**page.evaluate(READ), "profile": profile_snapshot(profile)}
            page.locator("#file-input").set_input_files(
                {"name": "animated-tiles.html", "mimeType": "text/html", "buffer": GAME}
            )
            page.wait_for_function("storageTest.received>0", timeout=20000)
            start = time.monotonic()
            for target in sorted({0, duration, *(s for s in (5, 30, 60, 90, 120) if s < duration)}):
                page.wait_for_timeout(max(0, (start + target - time.monotonic()) * 1000))
                sample = page.evaluate(READ)
                sample["wallSeconds"] = round(time.monotonic() - start, 3)
                sample["profile"] = profile_snapshot(profile)
                match = re.search(
                    r"缓存 (\d+) 帧 · JPEG ([\d.]+) MiB · 对象索引约 ([\d.]+) MiB", sample["title"]
                )
                if match:
                    sample.update(
                        retainedFrames=int(match[1]), jpegMiB=float(match[2]), indexMiB=float(match[3])
                    )
                elif not images:
                    sample["jpegMiB"] = sample["jpegBytes"] / 1048576
                report["samples"].append(sample)
                print(
                    sample["wallSeconds"],
                    sample["startMs"],
                    sample["endMs"],
                    sample["received"],
                    sample.get("jpegMiB"),
                    sample.get("indexMiB"),
                    sample["profile"]["logicalBytes"],
                    flush=True,
                )
        finally:
            context.close()
        report["afterBrowserExit"] = profile_snapshot(profile)
        report["downloadDirectoryFiles"] = [f.name for f in downloads.rglob("*") if f.is_file()]
    last = report["samples"][-1]
    report["checks"] = {
        "recordedAndIndexed": last["indexed"] > 0 and last.get("retainedFrames", 0) > 0,
        "retention": (
            0 < last["endMs"] - last["startMs"] <= 120000
            and (duration <= 122 or last["received"] > last["retainedFrames"])
        )
        if images
        else (last["startMs"] == report["samples"][0]["startMs"] and last["endMs"] >= (duration - 1) * 1000),
        "cacheBound": last["indexMiB"] <= 8
        and (
            last["jpegMiB"] <= 48 and last["retainedFrames"] <= 1600
            if images
            else last["stateMiB"] <= 64 and last["jpegBytes"] == 0 and last["retainedFrames"] <= 4096
        ),
        "noDownload": not report["downloads"] and not report["downloadDirectoryFiles"],
        "noFileOrDatabaseWrites": all(k.startswith("Storage.") for k in last["writes"]),
        "noRecordingInDraft": not any(s["draftContainsRecording"] for s in report["samples"]),
        "noPageErrors": not report["errors"],
    }
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seconds", type=int, default=130)
    parser.add_argument("--images", action="store_true")
    parser.add_argument("--output", type=Path, default=ROOT / "evidence/state-timeline/storage.json")
    args = parser.parse_args()
    if args.seconds < 1:
        parser.error("--seconds must be positive")
    data = measure(args.seconds, args.images)
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(data["checks"])
    if not all(data["checks"].values()):
        raise SystemExit(1)

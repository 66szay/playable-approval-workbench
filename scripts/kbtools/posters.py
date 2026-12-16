"""Optional Chrome QA and rendered card covers. Never executes code inside imported projects."""

import argparse
import base64
import hashlib
import json
import shutil
from pathlib import Path
from zipfile import ZipFile
import sys

if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from kbtools.operations import poster_key
else:
    from .operations import poster_key

# Sample pixels rendered by the workbench itself. Keep the originals intact.
SAMPLE = """(view) => {
    const canvas=view.querySelector('canvas');
    if(!canvas || !canvas.width)return null;
    const target=document.createElement('canvas');
    target.width=320;target.height=216;
    const ctx=target.getContext('2d',{willReadFrequently:true});
    const s=Math.min(320/canvas.width,216/canvas.height);
    const w=canvas.width*s,h=canvas.height*s;
    ctx.drawImage(canvas,(320-w)/2,(216-h)/2,w,h);
    let left=320,right=-1,top=216,bottom=-1,count=0,opacity=0;
    const pixels=ctx.getImageData(0,0,320,216).data;
    for(let y=0,i=3;y<216;++y)for(let x=0;x<320;++x,i+=4){
      if(pixels[i]<15)continue;
      opacity+=pixels[i]/255;
      left=Math.min(left,x);right=Math.max(right,x);
      top=Math.min(top,y);bottom=Math.max(bottom,y);count++;
    }
    if(count<3)return null;
    const crop=document.createElement('canvas');
    crop.width=320;crop.height=216;
    const cw=right-left+1,ch=bottom-top+1;
    const fit=Math.min(300/cw,197/ch,10);
    crop.getContext('2d').drawImage(canvas,
      (left-(320-w)/2)/s,(top-(216-h)/2)/s,cw/s,ch/s,
      (320-cw*fit)/2,(216-ch*fit)/2,cw*fit,ch*fit);
    return {count,weight:opacity*Math.sqrt(opacity/(cw*ch)),data:crop.toDataURL('image/webp',.87).split(',')[1]};
}"""


def render(html, source, folder, only=None, reuse=None):
    from playwright.sync_api import sync_playwright

    with ZipFile(source) as archive:
        doc = json.loads(archive.read("knowledge.json"))
    folder.mkdir(parents=True, exist_ok=True)
    manifest = {"id": doc["id"], "workbench": html.name, "results": []}
    rows = [
        e
        for e in doc["entries"]
        if (
            e["kind"] == "model"
            or e.get("preview", {}).get("type") in ("clip", "particle", "spine", "layout")
        )
        and (not only or e["kind"] in only)
    ]
    files = {f["id"]: f for f in doc["files"]}
    entries = {e["id"]: e for e in doc["entries"]}
    failures = []
    prior = {}
    if reuse:
        old = json.loads((reuse / "covers.json").read_bytes())
        if old.get("id") != doc["id"]:
            raise ValueError("封面库标识不符")
        prior = {r["id"]: r for r in old["results"] if not r.get("error")}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        page = browser.new_page(offline=True, viewport={"width": 1460, "height": 920})
        page.set_default_timeout(14000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)[:400]))
        page.goto(html.resolve().as_uri(), timeout=120000)
        if not page.locator("#kb-seed").count():
            page.locator("#library-open").click()
            page.locator("#kb-empty").wait_for()
            page.locator("#kb-import-file").set_input_files(source)
        page.locator("#kb-grid .kb-open").first.wait_for(timeout=120000)
        for idx, row in enumerate(rows):
            entry = row["id"]
            result = {"id": entry, "kind": row["kind"], "source": row["title"], "error": None}
            result["originalDigest"] = poster_key(files, entries, row)
            previous = prior.get(entry)
            if previous and previous["originalDigest"] == result["originalDigest"]:
                name = previous["file"]
                saved = (reuse / name).resolve()
                if (
                    saved.parent == reuse.resolve()
                    and saved.name == name
                    and hashlib.sha256(saved.read_bytes()).hexdigest() == previous["sha256"]
                ):
                    if saved != (folder / name).resolve():
                        shutil.copyfile(saved, folder / name)
                    manifest["results"].append(previous)
                    continue
            result["file"] = hashlib.sha256(entry.encode()).hexdigest()[:20] + ".webp"
            dest = folder / result["file"]
            try:
                page.evaluate(
                    """id=>{
                  const search=document.querySelector('#kb-search');
                  search.value=id;
                  search.dispatchEvent(new Event('input'));
                  document.querySelector('#kb-state').dispatchEvent(new Event('change'));
                }""",
                    entry,
                )
                page.wait_for_function(
                    """id=>document.querySelector('#kb-grid [data-current=true]')?.dataset.id===id &&
                  document.querySelector('#kb-preview .kb-preview')?.dataset.status""",
                    arg=entry,
                )
                preview = page.locator("#kb-preview .kb-preview")
                if preview.get_attribute("data-status") != "ready":
                    raise ValueError(preview.inner_text()[:210])
                result["details"] = page.locator("#kb-preview .kb-fidelity").inner_text()
                if row.get("preview", {}).get("type") == "layout":
                    page.wait_for_timeout(940 if row["kind"] == "settlement" else 120)
                    slider = page.locator("#kb-preview .kb-seek")
                    if slider.count():
                        slider.evaluate("s=>{s.value=520;s.dispatchEvent(new Event('input'))}")
                    dest = dest.with_suffix(".png")
                    result["file"] = dest.name
                    page.locator("#kb-preview .kb-composite").screenshot(path=dest)
                else:
                    slider = page.locator("#kb-preview .kb-seek")
                    frames = []
                    for pos in [12, 44, 100, 190, 340, 540, 785, 940] if slider.count() else [0]:
                        if pos:
                            slider.evaluate("(s,t)=>{s.value=t;s.dispatchEvent(new Event('input'))}", pos)
                        sample = preview.evaluate(SAMPLE)
                        if sample:
                            sample["pos"] = pos
                            frames.append(sample)
                    if not frames:
                        raise ValueError("预览已载入，抽样画面中没有可见像素")
                    stable = [r for r in frames if 310 <= r["pos"] <= 905] if row["kind"] == "spine" else []
                    chosen = max(stable or frames, key=lambda r: r["weight"])
                    result["timePermille"] = chosen["pos"]
                    dest.write_bytes(base64.b64decode(chosen["data"]))
                    result["samples"] = len(frames)
                    result["distinct"] = len({s["data"] for s in frames})
                result["sha256"] = hashlib.sha256(dest.read_bytes()).hexdigest()
            except Exception as err:
                result["error"] = str(err)[:280]
                failures.append(result)
                print("WARN", entry, result["source"], result["error"], flush=True)
            manifest["results"].append(result)
            if idx % 12 == 0 or idx + 1 == len(rows):
                print(idx + 1, "/", len(rows), "issues", len(failures), flush=True)
                (folder / "covers.json").write_text(
                    json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf8"
                )
        manifest["pageErrors"] = errors
        manifest["browser"] = browser.version
        browser.close()
    (folder / "covers.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf8")
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["html", "source", "out"]:
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--only", nargs="+")
    parser.add_argument("--reuse", type=Path)
    args = parser.parse_args()
    report = render(args.html, args.source, args.out, args.only, args.reuse)
    if report["pageErrors"] or any(r.get("error") for r in report["results"]):
        raise SystemExit(1)

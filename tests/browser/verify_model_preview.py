"""Open real single-file inputs offline and verify the model dialog and WebGL pixels.

python tests/browser/verify_model_preview.py distribution/playable-workbench.html report-dir \
  --creator game.html "part of model name" --glb animated.glb
Use --every-model for an exhaustive scan of the current scene and its loaded prefab meshes.
"""
import argparse
import base64
import hashlib
import json
import struct
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def pixels(dialog):
    return dialog.locator('canvas').evaluate("""canvas => {
        const gl=canvas.getContext('webgl2'),w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
        const data=new Uint8Array(w*h*4);
        gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data);
        let count=0,hash=0;
        for(let i=3;i<data.length;i+=4)if(data[i]){
            count++;hash=(Math.imul(hash,31)+i+data[i-3]+data[i-2]+data[i-1])|0;
        }
        return {count,hash};
    }""")


def inspect(page, card, image=None, animated=False):
    thumb = card.locator('.model-open img')
    expect(thumb).to_be_visible(timeout=15000)
    expect(page.locator('.model-viewer')).not_to_be_visible()
    if image: card.screenshot(path=image.with_name('card-' + image.name))
    thumb.click()
    dialog=page.locator('.model-viewer')
    expect(dialog).not_to_have_attribute('data-state', 'loading', timeout=15000)
    assert dialog.get_attribute('data-state')=='ready', dialog.inner_text()
    before=pixels(dialog)
    result={'name':card.get_attribute('data-model'), 'stats':dialog.locator('.mv-stats').inner_text(),
            'caption':dialog.locator('.mv-caption').inner_text(), 'pixels':before['count']}
    assert before['count']>0, result
    if image:
        page.screenshot(path=image)
        dialog.locator('[data-mode=wire]').click()
        assert pixels(dialog)['hash']!=before['hash'], result
        dialog.locator('[data-mode=solid]').click()
        dialog.locator('[data-light]').click()
        expect(dialog.locator('.mv-stage.mv-light')).to_be_visible()
        dialog.locator('[data-mode=material]').click()
        dialog.locator('[data-rotate]').click()
        page.wait_for_timeout(300)
        dialog.locator('[data-rotate]').click()
        assert pixels(dialog)['hash']!=before['hash'], result
        dialog.locator('[data-reset]').click()
        dialog.locator('.mv-parts button[data-filter="0"]').click()
        expect(dialog.locator('.mv-stats')).to_contain_text('1 个网格')
        dialog.locator('[data-refresh]').click()
        expect(dialog).to_have_attribute('data-state', 'ready')
        assert pixels(dialog)['count']>0
        if animated:
            dialog.locator('select').select_option('0')
            dialog.locator('[data-play]').click()
            page.wait_for_function("Number(document.querySelector('.mv-animation input').value)>0")
            dialog.locator('[data-play]').click()
            result['animation']=dialog.locator('select').input_value()
        page.set_viewport_size({'width':390,'height':844})
        expect(dialog.locator('canvas')).to_be_visible()
        assert dialog.evaluate("d=>d.scrollWidth<=d.clientWidth+1")
        assert pixels(dialog)['count']>0
        page.screenshot(path=image.with_name(image.stem+'-narrow.png'))
        page.set_viewport_size({'width':1440,'height':920})
    dialog.locator('[data-close]').click()
    expect(dialog).to_have_count(0)
    return result


def check_export(page, source, scene):
    # Preview operations are read-only. An unmodified export must have the
    # original source and reload outside the workbench, even with compact blocks.
    with page.expect_download() as download:
        page.locator('#export-game').click()
    with tempfile.TemporaryDirectory() as temp:
        copy=Path(temp)/'reopened.html'
        download.value.save_as(copy)
        assert copy.read_bytes()==source.read_bytes()
        standalone=page.context.new_page()
        standalone.goto(copy.as_uri())
        standalone.wait_for_function("window.cc?.director?.getScene?.()?.getComponentsInChildren('cc.MeshRenderer').length>0")
        assert standalone.evaluate("cc.director.getScene().name")==scene
        standalone.close()
    return {'unchanged':True,'reopenedScene':scene}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workbench',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('--creator',action='append',nargs=2,default=[],metavar=('HTML','SEARCH'))
    parser.add_argument('--glb',type=Path)
    parser.add_argument('--every-model',action='store_true')
    args=parser.parse_args()
    if not args.creator and not args.glb:
        parser.error('Supply --creator or --glb')
    args.out.mkdir(parents=True, exist_ok=True)
    report={'workbench':digest(args.workbench),'offline':True,'inputs':[],'errors':[]}
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='chrome',args=['--enable-unsafe-swiftshader'])
        entries=args.creator+([(str(args.glb),'')] if args.glb else [])
        for serial,(source,search) in enumerate(entries,1):
            path=Path(source)
            context=browser.new_context(offline=True,viewport={'width':1440,'height':920})
            page=context.new_page()
            page.on('pageerror',lambda e: report['errors'].append(str(e)[:400]))
            page.goto(args.workbench.resolve().as_uri())
            animated=False
            if path.suffix.lower()=='.glb':
                data=path.read_bytes()
                animated=bool(json.loads(data[20:20+struct.unpack_from('<I',data,12)[0]]).get('animations'))
                html=b'<html><script>const model="data:model/gltf-binary;base64,'+base64.b64encode(data)+b'";</script></html>'
                page.locator('#file-input').set_input_files({'name':'fixture.html','mimeType':'text/html','buffer':html})
            else:
                page.locator('#file-input').set_input_files(path)
                frame=page.locator('#game-frame').element_handle().content_frame()
                frame.wait_for_function("window.cc?.director?.getScene?.()?.getComponentsInChildren('cc.MeshRenderer').length>0")
                scene=frame.evaluate("cc.director.getScene().name")
                original=frame.evaluate_handle("""()=>{
                    const scene=cc.director.getScene();
                    const renderer=scene.getComponentsInChildren('cc.MeshRenderer').find(r=>r.mesh && r.sharedMaterials[0]);
                    const mesh=renderer.mesh,mat=renderer.sharedMaterials[0];
                    return ()=>cc.director.getScene()===scene && renderer.mesh===mesh && renderer.sharedMaterials[0]===mat;
                }""")
            page.locator('[data-work=assets]').click()
            page.locator('#group-model>summary').click()
            page.locator('#model-refresh').click()
            cards=page.locator('.model-card')
            page.locator('#model-search').fill(search)
            expect(cards.first).to_be_visible(timeout=12000)
            image=args.out/f'model-{serial}.png'
            result={'source':path.name,'sha256':digest(path),'models':[inspect(page,cards.first,image,animated)]}
            page.locator('#model-search').fill('')
            result['total']=cards.count()
            report['inputs'].append(result)
            if args.every_model:
                for index in range(cards.count()):
                    item=cards.nth(index)
                    if item.get_attribute('data-model')==result['models'][0]['name']:continue
                    entry=inspect(page,item)
                    result['models'].append(entry)
                    print(entry['name'],entry['stats'],entry['pixels'],flush=True)
            if path.suffix.lower()!='.glb':
                assert original.evaluate("check=>check()")
                result['originalSceneAndMaterialIntact']=True
                result['export']=check_export(page,path,scene)
            context.close()
            (args.out/'models.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
        browser.close()
    assert not report['errors'],report['errors']
    print(args.out/'models.json')


if __name__=='__main__':
    main()

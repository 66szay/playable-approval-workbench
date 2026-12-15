"""Verify workbench themes and an imported game's isolation using offline Chrome."""
import argparse
import hashlib
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from review_test_support import WORKBENCH, live_frame


GAME=b"""<!doctype html><body><button id="play">Play</button><output>0</output>
<script>window.gameSession=Math.random().toString(36);
play.onclick=()=>document.querySelector('output').textContent=Number(document.querySelector('output').textContent)+1;
</script></body>"""


def check_menu(page,ids=None):
    menu=page.locator('#theme-menu')
    button=page.locator('#theme-button')
    button.click()
    expect(menu).to_be_visible()
    choices=menu.locator('button[data-theme]')
    expect(choices).to_have_count(6)
    themes=choices.evaluate_all('els=>els.map(el=>el.dataset.theme)')
    assert len(set(themes))==6 and all(themes),themes
    if ids:
        assert themes==ids,(themes,ids)
    # Opening the menu must keep it usable on a narrow screen. Scrollable menus
    # may show only a subset of rows at once, but the popup itself must fit.
    bounds=page.evaluate("""()=>{
      const box=id=>{const r=document.getElementById(id).getBoundingClientRect();return [r.left,r.top,r.right,r.bottom]};
      const items={button:box('theme-button'),menu:box('theme-menu')};
      return {items,w:innerWidth,h:innerHeight,docWidth:document.documentElement.scrollWidth};
    }""")
    assert bounds['docWidth']<=bounds['w']+1,bounds
    for left,top,right,bottom in bounds['items'].values():
        assert left>=-1 and top>=-1 and right<=bounds['w']+1 and bottom<=bounds['h']+1,bounds
        assert right>left and bottom>top,bounds
    return choices,themes


def colors(page):
    return page.evaluate("""()=>['body','.masthead','.panel','.brand-mark','#tree-search','#import-button'].map(s=>{
        const style=getComputedStyle(document.querySelector(s));
        return [style.color,style.backgroundColor,style.backgroundImage,style.borderTopColor];
    })""")


def click_outside(page):
    # Find a visible, non-interactive part of the workbench outside the popup.
    point=page.evaluate("""()=>{
      for(let y=4;y<innerHeight;y+=12)for(let x=4;x<innerWidth;x+=16){
        const el=document.elementFromPoint(x,y);
        if(el && !el.closest('#theme-menu,#theme-button,button,a,input,label,select,iframe,[role=separator]'))return [x,y];
      }
    }""")
    assert point,'No visible area outside the theme menu'
    page.mouse.click(*point)


def check(context, html, width, height, out):
    page=context.new_page()
    page.set_viewport_size({'width':width,'height':height})
    page.goto(html.as_uri(),wait_until='domcontentloaded')
    page.locator('#file-input').set_input_files({'name':'theme-fixture.html','mimeType':'text/html','buffer':GAME})
    expect(page.locator('#pause-button')).to_be_enabled()
    frame=live_frame(page)
    frame.locator('#play').click()
    expect(frame.locator('output')).to_have_text('1')
    token=frame.evaluate('gameSession')
    dark='matchMedia("(prefers-color-scheme:dark)").matches'
    assert frame.evaluate(dark),'The fixture expects dark mode at startup'
    menu=page.locator('#theme-menu')
    root=page.locator('html')
    options,ids=check_menu(page)
    if out:
        page.screenshot(path=out/f'theme-menu-{width}.png')
    previous=root.get_attribute('data-theme')
    page.keyboard.press('Escape')
    expect(menu).to_be_hidden()
    assert root.get_attribute('data-theme')==previous
    check_menu(page)
    click_outside(page)
    expect(menu).to_be_hidden()
    assert root.get_attribute('data-theme')==previous
    rows=[]
    for i,key in enumerate(ids):
        options,_=check_menu(page,ids)
        choice=options.nth(i)
        choice.scroll_into_view_if_needed()
        label=choice.inner_text().strip() or choice.get_attribute('aria-label') or choice.get_attribute('title')
        assert label,label
        choice.click()
        expect(root).to_have_attribute('data-theme',key)
        expect(menu).to_be_hidden()
        assert frame.evaluate('gameSession')==token,'The game was reloaded'
        expect(frame.locator('output')).to_have_text('1')
        assert frame.evaluate(dark),f'{key} changed prefers-color-scheme inside the game'
        actual_colors=colors(page)
        if out and width==1440:
            page.screenshot(path=out/f'theme-{i+1}-{width}.png')
        reopened=context.new_page()
        try:
            reopened.goto(html.as_uri(),wait_until='domcontentloaded')
            expect(reopened.locator('html')).to_have_attribute('data-theme',key)
            assert colors(reopened)[:4]==actual_colors[:4],'Reopened page differs from the selected theme'
        finally:
            reopened.close()
        rows.append({'id':key,'label':label,'palette':actual_colors})
    assert len({json.dumps(row['palette']) for row in rows})==6,'Two themes use the same visible palette'
    frame.locator('#play').click()
    expect(frame.locator('output')).to_have_text('2')
    page.close()
    return {'viewport':[width,height],'themes':rows,'reopenCount':6,'escapePreservesTheme':True,
            'outsideClickPreservesTheme':True,'sameGameSession':True,'gameRemainsDark':True}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--html',type=Path,default=WORKBENCH)
    parser.add_argument('--out',type=Path,help='Optional directory for screenshots and the JSON report')
    args=parser.parse_args()
    if args.out:
        args.out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as sw:
        b=sw.chromium.launch(channel='chrome')
        try:
            reports=[]
            errors=[]
            for w,h in [(1440,960),(390,844)]:
                ctx=b.new_context(offline=True,color_scheme='dark',viewport={'width':w,'height':h})
                try:
                    ctx.on('weberror',lambda event:errors.append(str(event.error)))
                    reports.append(check(ctx,args.html.resolve(),w,h,args.out))
                finally:
                    ctx.close()
            assert not errors,errors
            report={'viewports':reports,'pageErrors':errors,'offline':True,'browser':b.version,
                    'workbenchSha256':hashlib.sha256(args.html.read_bytes()).hexdigest()}
            data=json.dumps(report,indent=2,ensure_ascii=False)
            if args.out:
                (args.out/'theme-verification.json').write_text(data+'\n',encoding='utf8')
            print(data)
        finally:
            b.close()

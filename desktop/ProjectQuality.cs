#if DESKTOP_QA
using System;
using System.Threading.Tasks;

namespace PlayableWorkbench
{
    sealed partial class Workbench
    {
        async Task ProjectAction(string id)
        {
            var button = "Array.from(document.querySelectorAll('[data-pj=" + id + "]')).find(b=>b.getClientRects().length&&(!document.getElementById('pj-dialog').open||b.closest('#pj-dialog')))";
            await WaitFor(button + " && !$('pj-dialog').hasAttribute('aria-busy')");
            await Eval(button + ".click()");
            await WaitFor("!$('pj-dialog').hasAttribute('aria-busy')");
        }
        async Task VerifyProjectSwitch()
        {
            await TapControl("project-menu");
            await ProjectAction("convert");
            await Eval("($('pj-name').value='切换版本保存测试',$('pj-name').dispatchEvent(new Event('input',{bubbles:true})))");
            await ProjectAction("create");
            await ProjectAction("preview");
            await WaitFor("!$('pj-dialog').open && !$('brush-button').disabled");
            await TapControl("brush-button");
            await Eval("($('note-text').value='跨版本保留的测试批注',$('note-text').dispatchEvent(new Event('input',{bubbles:true})))");
            // Switch immediately with a draft, before the debounced background save.
            await TapControl("ds-settings");
            await TapControl("ds-edition");
            await WaitFor("!document.body?.classList.contains('lite') && $('pj-recent')?.textContent.includes('切换版本保存测试') && !$('ds-model').disabled", 35000);
            await ProjectAction("resume");
            await ProjectAction("activity");
            await WaitFor("$('pj-page').textContent.includes('跨版本保留的测试批注')");
            await Shot("desktop-project");
            await TapControl("pj-close");
        }
    }
}
#endif

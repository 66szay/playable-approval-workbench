#if DESKTOP_QA
using System;
using System.Threading.Tasks;

namespace PlayableWorkbench
{
    sealed partial class Workbench
    {
        System.Diagnostics.ProcessStartInfo folderRequest;
        async Task VerifyFolderButton(string root)
        {
            folderRequest = null;
            await TapControl("pj-open-folder");
            for (int i = 0; i < 40 && folderRequest == null; i++) await Task.Delay(50);
            if (folderRequest?.FileName != root || !folderRequest.UseShellExecute ||
                folderRequest.Verb != "open" || folderRequest.Arguments.Length != 0)
                throw new Exception("打开工程文件夹的目标不正确：" + folderRequest?.FileName);
            await WaitFor("!$('pj-dialog').open && !$('ds-dialog').open");
        }

        async Task ProjectAction(string id)
        {
            var button = "Array.from(document.querySelectorAll('[data-pj=" + id + "]')).find(b=>b.getClientRects().length&&(!document.getElementById('pj-dialog').open||b.closest('#pj-dialog')))";
            await WaitFor(button + " && !$('pj-dialog').hasAttribute('aria-busy')");
            await Eval(button + ".click()");
            await WaitFor("!$('pj-dialog').hasAttribute('aria-busy')");
        }
        async Task VerifyProjectSwitch()
        {
            await WaitFor("$('pj-open-folder').hidden");
            await TapControl("project-menu");
            await ProjectAction("convert");
            await Eval("($('pj-name').value='切换版本保存测试',$('pj-name').dispatchEvent(new Event('input',{bubbles:true})))");
            await ProjectAction("create");
            await WaitFor("$('ds-path').textContent==='切换版本保存测试' && $('ds-bar').dataset.status==='running'", 35000);
            if (settings.entry != null || !settings.managedProfile || !System.IO.File.Exists(settings.profile)
                || !System.IO.Directory.Exists(settings.inbox)) throw new Exception("工程绑定失败");
            var saved = System.IO.Path.Combine(home, "test-preferences.json");
            var legacy = settings.Copy();
            legacy.entry = "index.html";
            legacy.Save(saved);
            if (Preferences.Read(saved).entry != null) throw new Exception("旧版自动入口未恢复为跟随构建配置");
            legacy.entryOverride = true;
            legacy.Save(saved);
            if (Preferences.Read(saved).entry != "index.html") throw new Exception("手选入口被构建配置替代");
            await WaitFor("!$('pj-dialog').open && !$('brush-button').disabled && $('co-entry').title.includes('index.html')");
            string root = settings.project;
            await VerifyFolderButton(root);
            await TapControl("brush-button");
            await Eval("($('note-text').value='跨版本保留的测试批注',$('note-text').dispatchEvent(new Event('input',{bubbles:true})))");
            // Switch immediately with a draft, before the debounced background save.
            await TapControl("ds-settings");
            await TapControl("ds-edition");
            await WaitFor("!document.body?.classList.contains('lite') && $('pj-recent')?.textContent.includes('切换版本保存测试') && !$('ds-model').disabled", 35000);
            await ProjectAction("resume");
            await VerifyFolderButton(root);
            await Eval("$('pj-open-folder').dispatchEvent(new PointerEvent('pointerover',{bubbles:true,pointerType:'mouse'}))");
            await WaitFor("$('control-hint').matches(':popover-open') && $('control-hint').textContent === '打开工程文件夹'");
            await Shot("desktop-project-folder");
            await TapControl("pj-switch");
            await ProjectAction("activity");
            await WaitFor("$('pj-page').textContent.includes('跨版本保留的测试批注')");
            await Shot("desktop-project");
            await TapControl("pj-close");
        }
    }
}
#endif

#if DESKTOP_QA
using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace PlayableWorkbench
{
    // Included exclusively in the separate QA build, with disposable user data.
    sealed partial class Workbench
    {
        readonly string reports = Environment.GetEnvironmentVariable("WORKBENCH_QA_OUT");
        string TestHome()
        {
            Opacity = 0;
            ShowInTaskbar = false;
            WindowState = FormWindowState.Normal;
            ClientSize = new System.Drawing.Size(1500,900);
            return Environment.GetEnvironmentVariable("WORKBENCH_QA_HOME") ?? throw new InvalidOperationException("Missing QA home");
        }
        string FileAt(string name) => Path.Combine(reports,name);
        async Task<string> Eval(string expression)
        {
            return await core.ExecuteScriptAsync("(()=>{const $=id=>document.getElementById(id);return ("+expression+");})()");
        }
        async Task WaitFor(string expr, int timeout=20000)
        {
            var start=DateTime.UtcNow;
            do {
                if ((await Eval("!!("+expr+")"))=="true") return;
                await Task.Delay(140);
            } while((DateTime.UtcNow-start).TotalMilliseconds<timeout);
            string info=await Eval("['pj-message','pj-state','pj-title','ds-path','ds-status','ds-banner','ds-version','ds-model','co-notice','co-root','co-help','toast','ds-warning'].map(id=>$(id)?.textContent?.slice(0,280))");
            throw new TimeoutException(expr+" / "+status+" / "+message+" / "+info);
        }
        async Task TapControl(string id)
        {
            await WaitFor("$('"+id+"')?.getClientRects().length && !$('"+id+"').disabled");
            await Eval("$('"+id+"').click()");
            await Task.Delay(100);
        }
        async Task Shot(string name)
        {
            await Task.Delay(220);
            using (var stream=File.Create(FileAt(name+".png")))
                await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
        }
        void FailTest(Exception e)
        {
            File.WriteAllText(FileAt("desktop-failure.txt"),e.ToString(),Encoding.UTF8);
            Environment.ExitCode=1;
        }
        async Task VerifyStopped(int port)
        {
            using (var socket=new TcpClient()) {
                try { await socket.ConnectAsync("127.0.0.1",port); }
                catch (SocketException) { return; }
            }
            throw new Exception("Previous port is still open");
        }

        async Task VerifyDeferredBinding()
        {
            string key = null;
            foreach (var file in Directory.GetFiles(Path.Combine(home, "folders")))
                if (File.ReadAllText(file) == Path.GetDirectoryName(settings.project))
                    key = Path.GetFileName(file) + "/" + Path.GetFileName(settings.project);
            if (key == null) throw new Exception("未找到测试工程的目录令牌");
            // Hold the same gate used during service startup. The independent
            // folder response proves the preceding bind has reached the host.
            await transition.WaitAsync();
            try
            {
                await Eval("((key)=>{const pipe=window.chrome.webview;" +
                    "const check=({data})=>{if(data.type==='applied' && data.projectKey===key){" +
                    "window.qaBound=true;pipe.removeEventListener('message',check)}};" +
                    "pipe.addEventListener('message',check);pipe.postMessage('bindProject/'+key)})(" +
                    json.Serialize(key) + ")");
                await VerifyFolderButton(settings.project);
            }
            finally { transition.Release(); }
            await WaitFor("window.qaBound");
        }

        async Task Exercise()
        {
            try
            {
                const string ready="!$('ds-model').disabled && $('ds-model').options.length>1 && !$('co-online').hidden";
                await WaitFor(ready,42000);
                var source=await Eval("$('ds-version').textContent");
                var models=await Eval("[...$('ds-model').options].map(o=>o.value).filter(Boolean)");
                var picked=await Eval("$('ds-model').selectedOptions[0].text");
                await Shot("desktop-home");
                await TapControl("ds-settings");
                await WaitFor("$('ds-dialog').open");
                await Shot("desktop-settings");
                var effort=await Eval("$('ds-effort').selectedOptions[0]?.text");
                if(await Eval("$('ds-effort').options.length>1")=="true"){
                    await Eval("($('ds-effort').selectedIndex=1,$('ds-effort').dispatchEvent(new Event('change')))");
                    await WaitFor("$('co-effort').value && $('co-effort').value===$('ds-effort').value");
                    await Eval("($('ds-effort').selectedIndex=0,$('ds-effort').dispatchEvent(new Event('change')))");
                    await WaitFor("!$('co-effort').value && !$('co-effort').disabled");
                }
                await TapControl("ds-shortcut");
                await WaitFor("$('ds-shortcut').textContent.includes('已创建')");
                await TapControl("ds-auto");
                await WaitFor("!$('ds-auto').checked");
                await TapControl("ds-close");
                await TapControl("ds-settings");
                await TapControl("ds-refresh");
                await TapControl("ds-close");
                await WaitFor(ready+" && $('toast').textContent.includes('已刷新')");
                await TapControl(await Eval("document.body.hasAttribute('data-launch')")=="true" ? "ds-codex" : "co-tab");
                await TapControl("co-entry");
                await WaitFor("$('co-root').textContent.includes('1 包') && !$('co-sync').disabled");
                await Shot("desktop-chat");
                if (Live) {
                    await ExerciseLive();
                    await StopService();
                    closed=true;
                    Close();
                    return;
                }
                await Eval("($('ds-model').selectedIndex=$('ds-model').options.length-1,$('ds-model').dispatchEvent(new Event('change')))");
                await WaitFor("$('co-model').value && $('co-model').value===$('ds-model').value");
                await Eval("($('co-model').selectedIndex=0,$('co-model').dispatchEvent(new Event('change')))");
                await WaitFor("!$('ds-model').value && !$('ds-model').disabled");
                await Eval("($('co-text').value='临时草稿 · 不发送',window.qaFrame=$('game-frame'),true)");
                await Eval("(()=>{const frame=document.createElement('iframe');frame.hidden=true; frame.sandbox='allow-scripts';frame.srcdoc='<script>window.chrome?.webview?.postMessage(\"stop\")<\\/script>';document.body.append(frame);return true;})()");
                await Task.Delay(350);
                if(service==null||status!="running")throw new Exception("A child frame reached the native bridge");
                int first=service.Id;
                int port=new Uri(json.Deserialize<string>(await Eval("$('ds-address').textContent"))).Port;
                await TapControl("ds-settings");
                await TapControl("ds-power");
                await TapControl("ds-close");
                await WaitFor("$('ds-bar').dataset.status==='stopped' && $('co-online').hidden");
                await VerifyStopped(port);
                await Shot("desktop-stopped");
                await Eval("document.querySelector('[data-work=review]').click()");
                await Eval("($('note-text').value='停服批注 · 等待同步',$('note-text').dispatchEvent(new Event('input')))");
                await TapControl("add-note");
                await WaitFor("$('co-notice').textContent.includes('记录已暂存')");
                await TapControl(await Eval("document.body.hasAttribute('data-launch')")=="true" ? "ds-codex" : "co-tab");
                await TapControl("ds-channel");
                await WaitFor("$('ch-dialog').open");
                await Shot("desktop-channel");
                await TapControl("ch-close");
                await TapControl("co-start-service");
                await WaitFor(ready,42000);
                await WaitFor("$('co-record-count').textContent==='1'");
                int second=service.Id;
                int secondPort=new Uri(json.Deserialize<string>(await Eval("$('ds-address').textContent"))).Port;
                await TapControl("ds-settings");
                await TapControl("ds-restart");
                await TapControl("ds-close");
                await WaitFor(ready+" && $('ds-address').textContent!=='http://127.0.0.1:"+secondPort+"'",42000);
                await VerifyStopped(secondPort);
                int third=service.Id;
                await WaitFor("window.qaFrame===$('game-frame') && $('co-text').value==='临时草稿 · 不发送' && $('co-root').textContent.includes('1 包')");
                if(first==second||second==third)throw new Exception("Service did not restart");
                await Eval("$('co-text').value=''");
                int thirdPort=new Uri(json.Deserialize<string>(await Eval("$('ds-address').textContent"))).Port;
                string sample=Path.Combine(Path.GetDirectoryName(home),"新开发目录");
                Directory.CreateDirectory(sample);
                File.Copy(Path.Combine(app,"examples","approval-demo.html"),Path.Combine(sample,"index.html"));
                await TapControl("ds-settings");
                await WaitFor("$('ds-dialog').open");
                draft.project=sample;
                Post(new {type="draft",settings=draft});
                await TapControl("ds-apply");
                await WaitFor(ready+" && $('co-root').textContent.includes('新开发目录')",42000);
                await VerifyStopped(thirdPort);
                await Task.Delay(1000);
                await WaitFor("window.qaFrame===$('game-frame') && $('co-root').textContent==='新开发目录' && !$('co-record-count').textContent && !$('co-entry').hidden");
                await Shot("desktop-switch");
                await TapControl("ds-settings");
                await TapControl("ds-edition");
                await WaitFor("document.body?.classList.contains('lite') && "+ready,35000);
                await TapControl(await Eval("document.body.hasAttribute('data-launch')")=="true" ? "ds-codex" : "co-tab");
                await TapControl("co-entry");
                await WaitFor("$('co-root').textContent.includes('1 包') && $('file-name').textContent.includes('index.html')");
                await Shot("desktop-lite");
                ClientSize=new System.Drawing.Size(1100,730);
                await Task.Delay(320);
                await WaitFor("$('ds-bar').scrollWidth<=$('ds-bar').clientWidth && $('co-input').scrollWidth<=$('co-input').clientWidth+1");
                await Shot("desktop-compact");
                ClientSize=new System.Drawing.Size(1500,900);
                await TapControl("ds-settings");
                await WaitFor("!$('ds-auto').checked");
                await TapControl("ds-close");
                await VerifyProjectSwitch();
                int lastPort=new Uri(json.Deserialize<string>(await Eval("$('ds-address').textContent"))).Port;
                service.AbortInTest();
                await WaitFor("$('ds-bar').dataset.status==='error' && !$('ds-power').disabled");
                await VerifyStopped(lastPort);
                // A real profile can point at a separate build even though the
                // scaffold's original index.html still exists.
                string output = Directory.CreateDirectory(Path.Combine(settings.project, "dist")).FullName;
                File.Copy(Path.Combine(settings.project, "index.html"), Path.Combine(output, "day.html"));
                File.WriteAllText(settings.profile, "{\"entry\":\"dist/day.html\",\"checks\":[]}");
                await TapControl("ds-settings");
                await TapControl("ds-power");
                await TapControl("ds-close");
                await WaitFor(ready+" && $('co-entry').title.includes('dist/day.html')",42000);
                int recoveredPort=new Uri(json.Deserialize<string>(await Eval("$('ds-address').textContent"))).Port;
                await StopService();
                await VerifyStopped(recoveredPort);
                await TapControl("pj-switch");
                await ProjectAction("settings");
                await ProjectAction("leave");
                await WaitFor("$('pj-open-folder').hidden");
                await ProjectAction("new");
                await Eval("($('pj-name').value='空白工程',$('pj-name').dispatchEvent(new Event('input',{bubbles:true})))");
                await ProjectAction("create");
                await WaitFor("!$('pj-dialog').open && $('game-frame')?.clientHeight > 100 && !$('pj-save').disabled && $('pj-base').textContent.includes('#0001') && $('ds-path').textContent==='空白工程'");
                await VerifyDeferredBinding();
                await Task.Delay(2200);
                await Eval("($('note-text').value='在画面中央显示一个表情',$('note-text').dispatchEvent(new Event('input',{bubbles:true})))");
                await WaitFor("!$('add-note').disabled");
                await Shot("desktop-blank-viewport");
                await TapControl("add-note");
                await TapControl("ds-settings");
                await TapControl("ds-power");
                await TapControl("ds-close");
                await WaitFor(ready+" && $('co-root').textContent==='空白工程 · 开发中' && $('co-record-count').textContent==='1' && $('co-records').textContent.includes('在画面中央显示一个表情')",42000);
                await Shot("desktop-blank-note");
                await TapControl("co-tab");
                await WaitFor("$('co-root').getClientRects().length && $('co-root').title===$('ds-root').title && $('co-entry').title.includes('index.html') && $('co-develop').getClientRects().length");
                await Shot("desktop-blank-collaboration");
                await Eval("document.querySelector('[data-work=review]').click()");
                int blankPort=new Uri(json.Deserialize<string>(await Eval("$('ds-address').textContent"))).Port;
                await TapControl("pj-switch");
                await ProjectAction("settings");
                await ProjectAction("leave");
                await WaitFor("$('co-online').hidden && !$('co-root').textContent && !$('co-record-count').textContent");
                await ProjectAction("resume");
                await WaitFor("$('co-root').textContent==='空白工程 · 开发中' && $('co-record-count').textContent==='1'");
                await TapControl("pj-switch");
                await ProjectAction("settings");
                await ProjectAction("leave");
                await ProjectAction("new");
                await Eval("($('pj-name').value='另一个空白工程',$('pj-name').dispatchEvent(new Event('input',{bubbles:true})))");
                await ProjectAction("create");
                await WaitFor(ready+" && $('co-root').textContent==='另一个空白工程 · 开发中' && !$('co-record-count').textContent",42000);
                await VerifyStopped(blankPort);
                int otherPort=new Uri(json.Deserialize<string>(await Eval("$('ds-address').textContent"))).Port;
                await Eval("($('note-text').value='第二个工程的需求',$('note-text').dispatchEvent(new Event('input',{bubbles:true})))");
                await TapControl("add-note");
                await WaitFor("$('co-record-count').textContent==='1' && $('co-records').textContent.includes('第二个工程的需求')");
                await StopService();
                await VerifyStopped(otherPort);
                bool directoryAccess=await Eval("typeof showDirectoryPicker==='function'")=="true";
                var summary = new {
                    status="passed", runtime=core.Environment.BrowserVersionString,
                    installed=json.Deserialize<string>(source),
                    models=json.Deserialize<string[]>(models), choice=json.Deserialize<string>(picked),
                    effort=json.Deserialize<string>(effort), noCliOnPath=true, listRefresh=true, modelSwitch=true,
                    variants=new[]{"full","lite"}, previewAndDraftRetained=true, serviceStarts=7, closedPorts=7, directoryAccess, projectIsolation=true, crashRecovery=true,
                    blankProjectNote=true, blankProjectSync=true, identicalStarterIsolation=true, deferredProjectBind=true, profileEntry=true,
                    shortcutTargetChecked=true, projectFolderTargetChecked=true, draftSavedOnEditionSwitch=true, channelWhileStopped=true, offlineNoteReplayed=true, sandboxFrameIgnored=true,
                };
                File.WriteAllText(FileAt("desktop.json"),json.Serialize(summary),new UTF8Encoding(false));
                foreach (var file in new[]{"desktop-failure.txt","desktop-failure.png"})
                    if(File.Exists(FileAt(file))) File.Delete(FileAt(file));
                closed=true;
                Close();
            }
            catch
            {
                try { await Shot("desktop-failure"); } catch(Exception){}
                throw;
            }
        }
    }
}
#endif

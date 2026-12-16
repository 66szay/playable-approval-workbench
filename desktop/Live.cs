#if DESKTOP_QA
using System;
using System.IO;
using System.Text;
using System.Threading.Tasks;

namespace PlayableWorkbench
{
    sealed partial class Workbench
    {
        static bool Live => Environment.GetEnvironmentVariable("WORKBENCH_QA_LIVE")=="demo";
        async Task ExerciseLive()
        {
            if (!Live || settings.project!=null || settings.profile!=null) throw new Exception("QA demo only");
            var demo=File.ReadAllText(Path.Combine(app,"examples","approval-demo.html"));
            await Eval("document.querySelector('[data-work=packages]').click()");
            await Eval("(()=>{const transfer=new DataTransfer();transfer.items.add(new File(["+json.Serialize(demo)+",'\\n<!-- second -->'],'demo-B.html',{type:'text/html'}));$('pkg-files').files=transfer.files;$('pkg-files').dispatchEvent(new Event('change'));return true;})()");
            await WaitFor("$('co-root').textContent.includes('2 包')");
            await TapControl("pkg-check");
            await WaitFor("$('pkg-approval').open");
            await Eval("(()=>{for(const [id,text] of [['pkg-scene-note','领取按钮正常，两份练习包保留各自布局。'],['pkg-param-note','把每次领取积分 reward.points 从 2 调整为 7。'],['pkg-reviewer','桌面协同联调示例']]){$(id).value=text;$(id).dispatchEvent(new Event('input'));}document.querySelector('#pkg-approval [value=changes]').click();return true;})()");
            await WaitFor("!$('pkg-approval').open && Number($('co-record-count').textContent)>0");
            await TapControl("ds-codex");
            await Eval("$('co-text').value='请读取工作台最新的审批退回意见，用工作台工具对当前两个试玩包一起调整参数，保留各自布局。提交批量导出计划后暂停，等我在面板确认。只使用工作台 MCP 工具，不修改源码。'");
            await TapControl("co-send");
            await WaitFor("$('co-progress').hidden && $('co-messages').children.length>1",130000);
            var tools=await Eval("[...document.querySelectorAll('#co-messages [data-type=tool] pre')].map(x=>x.textContent.split('\\n')[0])");
            File.WriteAllText(FileAt("live-tools.json"),tools,new UTF8Encoding(false));
            await Shot("live-chat");
            await Eval("document.querySelector('[data-co-view=jobs]').click()");
            await WaitFor("document.querySelector('#co-task-list [data-state=waiting] button.accent')");
            await Eval("document.querySelector('#co-task-list [data-state=waiting] button.accent').click()");
            await WaitFor("$('co-dialog').open && $('co-dialog-actions').innerText.includes('确认导出 2 份')");
            await Shot("live-plan");
            // Do not authorize anything else, even inside the disposable example.
            await WaitFor("[...document.querySelectorAll('#co-dialog .co-value')].length===2 && [...document.querySelectorAll('#co-dialog .co-value')].every(e=>e.innerText.trim().replace(/\\s/g,'')==='reward.points2→7')");
            await Eval("[...$('co-dialog-actions').querySelectorAll('button')].find(b=>b.textContent==='确认导出 2 份').click()");
            await WaitFor("document.querySelector('#co-task-list [data-state=succeeded] button')",65000);
            await Eval("document.querySelector('#co-task-list [data-state=succeeded] button').click()");
            await WaitFor("$('co-dialog').open && $('co-dialog-body').textContent.includes('verification.json')");
            await Shot("live-results");
            var files=Directory.GetFiles(service.Output,"verification.json",SearchOption.AllDirectories);
            if(files.Length!=1) throw new Exception("Expected one synthetic verification report");
            File.Copy(files[0],FileAt("live-verification.json"),true);
            var bundles = Directory.GetFiles(Path.GetDirectoryName(files[0]),"*.zip");
            if (bundles.Length != 1) throw new Exception("Expected the verified synthetic pair");
            File.Copy(bundles[0], FileAt("live-example.zip"),true);
            File.Copy(Path.Combine(home,"downloads","workbench.changes.json"), FileAt("live-review.json"),true);
        }
    }
}
#endif

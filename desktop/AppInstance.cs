using System;
using System.IO;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace PlayableWorkbench
{
    static partial class Program
    {
        // Opening the shortcut twice brings the existing editor back. A second
        // window cannot accidentally take ownership of a running project.
        static void RunEditor()
        {
            if (SelfCheck)
            {
                using (var isolated = new Workbench()) Application.Run(isolated);
                return;
            }
            string channel = @"Local\PlayableWorkbench-v2-" + WindowsIdentity.GetCurrent().User.Value;
            using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset, channel, out bool first))
            {
                if (!first) { wake.Set(); return; }
                using (var window = new Workbench())
                {
                    var subscription = ThreadPool.RegisterWaitForSingleObject(wake, (state, timeout) =>
                    {
                        try
                        {
                            if (!window.IsHandleCreated || window.IsDisposed) return;
                            window.BeginInvoke((Action)(() =>
                            {
                                if (window.WindowState == FormWindowState.Minimized) window.WindowState = FormWindowState.Normal;
                                window.Activate();
                            }));
                        }
                        catch (InvalidOperationException) { }
                    }, null, Timeout.Infinite, false);
                    try { Application.Run(window); }
                    finally { subscription.Unregister(null); }
                }
            }
        }
    }
    sealed partial class Workbench
    {
        // Release smoke check: no project path arguments and no model turn.
        // Use a new disposable WebView profile and exit through normal shutdown.
        async Task CheckDistribution()
        {
            var start = DateTime.UtcNow;
            Environment.ExitCode = 3;
            while ((DateTime.UtcNow - start).TotalSeconds < 55)
            {
                if (status == "error") break;
                if (service != null && status == "running")
                {
                    const string expr = "(()=>{const $=id=>document.getElementById(id);" +
                        "return $('ds-bar')?.dataset.status==='running' && !$('co-online').hidden &&" +
                        " !$('ds-power').disabled && !$('ds-restart').disabled && " +
                        " (!$('ds-model').disabled || !!$('ds-banner').textContent);})()";
                    if (await core.ExecuteScriptAsync(expr) == "true")
                    {
                        Environment.ExitCode = 0;
                        break;
                    }
                }
                await Task.Delay(170);
            }
            Close();
        }
    }
}

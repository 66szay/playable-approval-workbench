using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace PlayableWorkbench
{
    // Created and consumed on the WinForms UI context. No shell or console.
    sealed class ServiceHost : IDisposable
    {
        readonly Process node = new Process();
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 32768 };
        readonly TaskCompletionSource<bool> exited = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        StreamWriter pipe;
        OwnedJob job;
        bool stopping, disposed;
        public event Action Lost;
        public string Inbox { get; private set; }
        public string Output { get; private set; }
#if DESKTOP_QA
        public int Id => node.Id;
        public void AbortInTest() => node.Kill();
#endif

        static string RunningCodex()
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string root = Path.Combine(local, "OpenAI", "Codex", "bin") + Path.DirectorySeparatorChar;
            string found = null;
            foreach (Process p in Process.GetProcessesByName("codex"))
            {
                using (p)
                {
                    try
                    {
                        string binary = p.MainModule.FileName;
                        if (binary.StartsWith(root, StringComparison.OrdinalIgnoreCase)) found = binary;
                    }
                    catch (Exception) { /* other users' processes are never required */ }
                }
            }
            return found;
        }

        public async Task<Dictionary<string, object>> Start(string app, string home, Preferences settings)
        {
            var info = node.StartInfo;
            info.WorkingDirectory = app;
            info.FileName = Path.Combine(app, "node.exe");
            info.Arguments = "companion/desktop.js";
#if DESKTOP_QA
            if (Environment.GetEnvironmentVariable("WORKBENCH_QA_LIVE")=="demo")
                info.Arguments="--import ./desktop-ephemeral.mjs companion/desktop.js";
#endif
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.WindowStyle = ProcessWindowStyle.Hidden;
            info.RedirectStandardInput = info.RedirectStandardOutput = info.RedirectStandardError = true;
            info.StandardOutputEncoding = info.StandardErrorEncoding = new UTF8Encoding(false);
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            info.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
            node.EnableRaisingEvents = true;
            node.Exited += (s, e) => exited.TrySetResult(true);
            foreach (string file in new[]{"node.exe","vendor/package.json","vendor/fflate/fflate-0.8.2.min.js",
                                         "companion/desktop.js","node_modules/ws/package.json",
                                         "node_modules/@modelcontextprotocol/sdk/package.json","node_modules/playwright-core/package.json"})
                if (!File.Exists(Path.Combine(app, file)))
                    throw new IOException("缺少 app/" + file + "，请完整解压工作台。");
            if (!node.Start()) throw new IOException("无法启动本机协同服务。");
            try
            {
                job = new OwnedJob(node);
                node.BeginErrorReadLine(); // Drain without persisting arguments or account data.
                pipe = new StreamWriter(node.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = true };
                pipe.WriteLine(json.Serialize(new
                {
                    type = "start",
                    dataDir = home,
                    project = settings.project,
                    entry = settings.entry,
                    // Let the service validate the managed build.json inside
                    // the project just as it does for browser-bound projects.
                    profile = settings.managedProfile ? null : settings.profile,
                    managedProfile = settings.managedProfile,
                    inbox = settings.inbox,
                    codex = settings.codex,
                    runningCodex = RunningCodex()
                }));
                var result = await Read();
                ObserveExit();
                return result;
            }
            catch
            {
                if (!node.HasExited && job == null) node.Kill();
                throw;
            }
        }
        async void ObserveExit()
        {
            await exited.Task;
            if (!stopping && !disposed) Lost?.Invoke();
        }
        public async Task<Dictionary<string, object>> Pair()
        {
            pipe.WriteLine("{\"type\":\"pair\"}");
            return await Read();
        }
        async Task<Dictionary<string, object>> Read()
        {
            var response = node.StandardOutput.ReadLineAsync();
            if (await Task.WhenAny(response, Task.Delay(25000)) != response)
                throw new TimeoutException("启动超时，请检查本机 Codex 和工程配置。");
            var line = await response;
            if (line == null) throw new IOException("服务启动失败，请检查解压后的 app 目录是否完整。");
            var packet = json.Deserialize<Dictionary<string, object>>(line);
            if ((string)packet["type"] == "error") throw new IOException((string)packet["message"]);
            if ((string)packet["type"] != "ready") throw new IOException("协同服务握手失败。");
            Inbox = (string)packet["inbox"];
            Output = (string)packet["output"];
            packet.Remove("inbox");
            packet.Remove("output");
            return packet;
        }
        public async Task Stop()
        {
            if (disposed) return;
            stopping = true;
            if (pipe != null && !exited.Task.IsCompleted)
            {
                try { pipe.WriteLine("{\"type\":\"stop\"}"); }
                catch (IOException) { }
                await Task.WhenAny(exited.Task, Task.Delay(8500));
            }
            job?.Dispose();
            if (pipe != null && !exited.Task.IsCompleted) await Task.WhenAny(exited.Task, Task.Delay(1500));
            Dispose();
        }
        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            job?.Dispose();
            try { pipe?.Dispose(); } catch (IOException) { }
            node.Dispose();
        }
    }
}

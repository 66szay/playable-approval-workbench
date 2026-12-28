using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace PlayableWorkbench
{
    static partial class Program
    {
        internal static bool SelfCheck { get; private set; }
        [STAThread]
        static void Main(string[] args)
        {
            SelfCheck = args.Length == 1 && args[0] == "--self-check";
            AppDomain.CurrentDomain.AssemblyResolve += (sender, e) =>
            {
                var name = new AssemblyName(e.Name).Name;
                if (name != "Microsoft.Web.WebView2.Core" && name != "Microsoft.Web.WebView2.WinForms") return null;
                return Assembly.LoadFrom(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app", "desktop", name + ".dll"));
            };
            try { Run(); }
            catch (Exception error)
            {
                Environment.ExitCode = 2;
                if (!SelfCheck) MessageBox.Show("请将试玩工作台.exe 和 app 目录完整解压到同一位置。\n" + error.Message,
                    "无法打开试玩工作台", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }
        [MethodImpl(MethodImplOptions.NoInlining)]
        static void Run()
        {
            CoreWebView2Environment.SetLoaderDllFolderPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app", "desktop"));
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
#if DESKTOP_QA
            using (var window = new Workbench()) Application.Run(window);
#else
            RunEditor();
#endif
        }
    }

    sealed partial class Workbench : Form
    {
        const string Origin = "https://workbench.playable.invalid";
        readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 32768 };
        readonly string app = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
        readonly string home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PlayableWorkbench", "v2");
        string PreferenceFile => Path.Combine(home, "desktop.json");
        string Distribution => Path.Combine(app, "distribution");
        string Page => Origin + "/" + (settings.lite ? "playable-workbench-lite.html" : "playable-workbench.html");
        Preferences settings, draft;
        ServiceHost service;
        CoreWebView2 core;
        readonly System.Threading.SemaphoreSlim transition = new System.Threading.SemaphoreSlim(1, 1);
        bool closing, closed, launched;
        TaskCompletionSource<bool> closeDecision;
        string status = "stopped", message = "";

        public Workbench()
        {
            Text = "试玩审批工作台  ·  Codex 协同开发";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(24, 26, 32);
            var area = Screen.PrimaryScreen.WorkingArea;
            MinimumSize = new Size(Math.Min(940, area.Width), Math.Min(650, area.Height));
            Size = new Size(Math.Min(1600, area.Width), Math.Min(1020, area.Height));
            if (area.Width <= 1680) WindowState = FormWindowState.Maximized;
            web.DefaultBackgroundColor = BackColor;
            Controls.Add(web);
            Shown += StartWindow;
            FormClosing += ClosingWindow;
            FormClosed += (s, e) => service?.Dispose();
#if DESKTOP_QA
            home = TestHome();
#else
            if (Program.SelfCheck)
            {
                home = Path.Combine(Path.GetTempPath(), "workbench-check-" + Guid.NewGuid().ToString("N"));
                Opacity = 0;
                ShowInTaskbar = false;
                WindowState = FormWindowState.Normal;
            }
#endif
        }

        void VerifyPage()
        {
            var release = json.Deserialize<Dictionary<string, string>>(File.ReadAllText(Path.Combine(Distribution, "release.json")));
            string path = Path.Combine(Distribution, new Uri(Page).AbsolutePath.Substring(1));
            using (var hash = SHA256.Create())
            using (var file = File.OpenRead(path))
            {
                string actual = BitConverter.ToString(hash.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
                if (actual != release[settings.lite ? "liteSha256" : "sha256"])
                    throw new InvalidDataException("工作台文件不完整，请重新解压 Windows 版。");
            }
        }

        async void StartWindow(object sender, EventArgs args)
        {
            try
            {
                Directory.CreateDirectory(home);
                settings = Preferences.Read(PreferenceFile);
                VerifyPage();
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(home, "DesktopWebView"));
                if (closed) return;
                await web.EnsureCoreWebView2Async(env);
                core = web.CoreWebView2;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.IsGeneralAutofillEnabled = false;
                core.Settings.IsPasswordAutosaveEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsWebMessageEnabled = true;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.SetVirtualHostNameToFolderMapping(new Uri(Origin).Host, Distribution, CoreWebView2HostResourceAccessKind.DenyCors);
                core.NavigationStarting += (s, e) => { if (e.Uri != Page) e.Cancel = true; };
                core.NewWindowRequested += (s, e) =>
                {
                    e.Handled = true;
                    if (e.IsUserInitiated && Uri.TryCreate(e.Uri, UriKind.Absolute, out Uri link)
                        && link.Scheme == "https" && link.Host == "github.com"
                        && link.AbsolutePath.StartsWith("/66szay/playable-approval-workbench/", StringComparison.Ordinal))
                        Process.Start(new ProcessStartInfo(link.AbsoluteUri) { UseShellExecute = true });
                };
                core.PermissionRequested += (s, e) =>
                {
                    if (!Trusted(e.Uri)) { e.State = CoreWebView2PermissionState.Deny; return; }
                    string kind = e.PermissionKind.ToString();
                    if (kind == "LocalNetworkAccess" || kind == "LoopbackNetwork")
                        e.State = CoreWebView2PermissionState.Allow;
                    else if (kind == "Camera" || kind == "Microphone" || kind == "Geolocation" || kind == "Notifications")
                        e.State = CoreWebView2PermissionState.Deny;
                };
                core.WebMessageReceived += Received;
#if DESKTOP_QA
                core.Profile.DefaultDownloadFolderPath=Directory.CreateDirectory(Path.Combine(home,"downloads")).FullName;
#endif
                core.Navigate(Page);
#if DESKTOP_QA
                await Exercise();
#else
                if (Program.SelfCheck) await CheckDistribution();
#endif
            }
            catch (Exception error)
            {
#if DESKTOP_QA
                FailTest(error);
#else
                if (Program.SelfCheck)
                {
                    Environment.ExitCode = 4;
                    closed = true;
                    Close();
                    return;
                }
                string hint = error is WebView2RuntimeNotFoundException
                    ? "请安装 Microsoft Edge WebView2 运行时后再打开工作台。" : error.Message;
                MessageBox.Show(this, hint, "无法打开试玩工作台", MessageBoxButtons.OK, MessageBoxIcon.Warning);
#endif
                closed = true;
                Close();
            }
        }
        bool Trusted(string value) => !closed && core != null && core.Source == Page && (value == Page || value == Origin + "/");
        void Post(object data)
        {
            if (core != null && Trusted(Page)) core.PostWebMessageAsJson(json.Serialize(data));
        }
        void Status(string next, string reason = "")
        {
            status = next;
            message = reason;
            Post(new { type = "status", status, message, settings });
        }
        async Task StartService()
        {
            Status("starting");
            var child = new ServiceHost();
            service = child;
            child.Lost += () =>
            {
                if (child != service) return;
                service = null;
                child.Dispose();
                Status("error", "本机服务意外退出，请重新启动。");
            };
            try
            {
                var packet = await child.Start(app, home, settings);
                if (child != service) return;
                Status("running");
                Post(packet);
            }
            catch
            {
                if (child == service) service = null;
                await child.Stop();
                throw;
            }
        }

        async Task StopService()
        {
            if (service != null)
            {
                Status("stopping");
                var current = service;
                service = null;
                await current.Stop();
            }
            Status("stopped");
        }

        string RegisteredFolder(string[] fields)
        {
            if (fields.Length != 3 || !Guid.TryParseExact(fields[1], "N", out var token))
                throw new IOException("请重新选择工程目录。");
            var parent = File.ReadAllText(Path.Combine(home, "folders", token.ToString("N")));
            string child = fields[2];
            if (child.Length == 0) return parent;
            if (child.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || child.TrimEnd('.', ' ') != child)
                throw new IOException("工程目录名无效。");
            return Path.Combine(parent, child);
        }

        static string CheckedProjectRoot(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(Path.Combine(path, ".workbench", "project.json")) ||
                (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("工程已移动，请重新打开工程目录。");
            return path;
        }

        async void Received(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!Trusted(e.Source) || e.Source != Page) return;
            string action = e.WebMessageAsJson;
            if (action == null || action.Length > 1024) return;
            try { action = json.Deserialize<string>(action); }
            catch (Exception) { return; }
            if (closing)
            {
                if (action == "allowClose" || action == "denyClose") closeDecision?.TrySetResult(action == "allowClose");
                return;
            }
            if (string.IsNullOrEmpty(action)) return;
            // Opening a folder is independent of the service restart triggered by bindProject.
            if (action == "openProjectFolder" || action.StartsWith("openProjectFolder/", StringComparison.Ordinal))
            {
                try
                {
                    // Accept a native directory token or the original drop, never a path from JS.
                    string path;
                    if (action == "openProjectFolder")
                    {
                        var items = e.AdditionalObjects;
                        path = items?.Count == 1 ? (items[0] as CoreWebView2File)?.Path : null;
                    }
                    else path = RegisteredFolder(action.Split('/'));
                    await Task.Yield();
                    if (closing || !Trusted(Page)) return;
                    var request = new ProcessStartInfo(CheckedProjectRoot(path)) { UseShellExecute = true, Verb = "open" };
#if DESKTOP_QA
                    folderRequest = request;
#else
                    Process.Start(request);
#endif
                }
                catch (Exception)
                {
                    Post(new { type = "folderError", message = "无法打开工程文件夹，请检查目录是否存在并重新打开工程。" });
                }
                return;
            }
            // A project can open while the automatic service is starting, or
            // during a previous restart. Its folder and binding handshakes need
            // a reply even then. Keep ignoring duplicate service button clicks.
            bool needsReply = action == "projectParent" || action == "pickParent" || action == "pickRoot"
                || action.StartsWith("bindProject/", StringComparison.Ordinal)
                || action.StartsWith("recentProject/", StringComparison.Ordinal);
            if (needsReply) await transition.WaitAsync();
            else if (!transition.Wait(0)) return;
            try
            {
                // Leave the WebView2 callback before opening any native modal UI.
                await Task.Yield();
                if (closing || !Trusted(Page)) return;
                string projectRoot = null, projectKey = null;
                if (action.StartsWith("bindProject/") || action.StartsWith("recentProject/"))
                {
                    string[] fields = action.Split('/');
                    projectRoot = CheckedProjectRoot(RegisteredFolder(fields));
                    projectKey = action.Substring(fields[0].Length + 1);
                    action = fields[0];
                }
                switch (action)
                {
                    case "recentProject":
                    case "pickParent":
                    case "pickRoot":
                    case "projectParent":
#if DESKTOP_QA
                        var parent = Path.Combine(Path.GetDirectoryName(home), "工作台工程");
#else
                        var parent = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "试玩工作台工程");
#endif
                        if (action == "projectParent") Directory.CreateDirectory(parent);
                        else if (action == "recentProject") parent = projectRoot;
                        else parent = Folder.Pick(Handle, action == "pickRoot" ? "打开工作台工程根目录" : "选择创建工程的父目录");
                        if (parent == null) { Post(new { type = "projectParent", cancelled = true }); break; }
                        string key = null;
                        if (action != "recentProject")
                        {
                            var registry = Directory.CreateDirectory(Path.Combine(home, "folders"));
                            using (var sha = SHA256.Create())
                                key = BitConverter.ToString(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(parent))).Replace("-", "").Substring(0, 32).ToLowerInvariant();
                            File.WriteAllText(Path.Combine(registry.FullName, key), parent);
                        }
                        var handle = core.Environment.CreateWebFileSystemDirectoryHandle(parent, CoreWebView2FileSystemHandlePermission.ReadWrite);
                        core.PostWebMessageAsJson(json.Serialize(new { type = "projectParent", key }), new List<object> { handle });
                        break;
                    case "hello":
                        Status(status, message);
                        if (service != null) Post(await service.Pair());
                        else if (!launched && settings.auto) await StartService();
                        launched = true;
                        break;
                    case "start":
                        if (service == null) await StartService();
                        else Post(await service.Pair());
                        break;
                    case "stop":
                        await StopService();
                        break;
                    case "restart":
                        await StopService();
                        await StartService();
                        break;
                    case "bindProject":
                        if (string.Equals(settings.project, projectRoot, StringComparison.OrdinalIgnoreCase)
                            && settings.profile != null && settings.inbox != null)
                        {
                            Post(new { type = "applied", projectKey });
                            break;
                        }
                        draft = settings.Copy();
                        draft.BindProject(projectRoot);
                        goto case "apply";
                    case "edit":
                        draft = settings.Copy();
                        Post(new { type = "draft", settings = draft });
                        break;
                    case "apply":
                        if (draft == null) return;
                        draft.Save(PreferenceFile);
                        bool run = service != null;
                        if (run) await StopService();
                        settings = draft;
                        draft = null;
                        Post(new { type = "applied", projectKey });
                        if (run) await StartService();
                        else Status("stopped");
                        break;
                    case "shortcut":
                        Post(new { type = "shortcut", message = Shortcut.Create() });
                        break;
                    case "toggleAuto":
                        settings.auto = !settings.auto;
                        if (draft != null) draft.auto = settings.auto;
                        settings.Save(PreferenceFile);
                        Status(status, message);
                        break;
                    case "edition":
                        settings.lite = !settings.lite;
                        VerifyPage();
                        settings.Save(PreferenceFile);
                        core.Navigate(Page);
                        break;
                    case "open/inbox":
                    case "open/output":
                        var folder = action == "open/inbox" ? service?.Inbox : service?.Output;
                        if (folder != null && Directory.Exists(folder))
                            Process.Start(new ProcessStartInfo(folder) { UseShellExecute = true, Verb = "open" });
                        break;
                    default:
                        string[] parts = action.Split('/');
                        if (draft == null || parts.Length != 2 || (parts[0] != "pick" && parts[0] != "clear")) return;
                        draft.Choose(this, parts[1], parts[0] == "clear");
                        Post(new { type = "draft", settings = draft });
                        break;
                }
            }
            catch (Exception error)
            {
                if (action == "hello" || action == "start" || action == "restart" || action == "apply" && draft == null)
                    Status("error", error.Message);
                else Post(new { type = "warning", message = error.Message });
            }
            finally { transition.Release(); }
        }

        async void ClosingWindow(object sender, FormClosingEventArgs e)
        {
            if (closed) return;
            e.Cancel = true;
            if (closing) return;
            closing = true;
            try
            {
                await Task.Yield();
                await transition.WaitAsync();
                transition.Release();
                if (Trusted(Page) && e.CloseReason == CloseReason.UserClosing)
                {
                    closeDecision = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                    var requested = await core.ExecuteScriptAsync("window.workbenchRequestClose?.() ?? false");
                    if (requested == "true")
                    {
                        var decision = closeDecision.Task;
                        var done = await Task.WhenAny(decision, Task.Delay(45000));
                        bool approved = done == decision ? await decision : !Program.SelfCheck && MessageBox.Show(this,
                            "工作区未完成保存，仍要退出吗？", "退出工作台", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes;
                        closeDecision = null;
                        if (!approved) { closing = false; return; }
                    }
                }
                Hide();
                await StopService();
            }
            catch (Exception) { service?.Dispose(); }
            closed = true;
            Close();
        }
    }
}

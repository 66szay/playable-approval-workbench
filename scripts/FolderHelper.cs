// Standalone Windows bridge for file:// workbenches. No web server, registry
// entries or startup tasks. Only an existing project directory can be opened.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

sealed class FolderHelper : ApplicationContext
{
    const string Title = "工程文件夹助手";
    readonly Dictionary<string, FileSystemWatcher> watchers =
        new Dictionary<string, FileSystemWatcher>(StringComparer.OrdinalIgnoreCase);
    readonly Control dispatcher = new Control();
    readonly NotifyIcon tray = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    bool disposed;

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        using (var helper = new FolderHelper())
        {
#if FOLDER_QA
            string testRoot = args[0];
            helper.Watch(testRoot);
            using (var timer = new Timer { Interval = 200 })
            {
                timer.Tick += (s, e) => {
                    if (File.Exists(Path.Combine(testRoot, ".stop"))) helper.ExitThread();
                };
                timer.Start();
                File.WriteAllText(Path.Combine(testRoot, ".ready"), "");
                Application.Run(helper);
            }
#else
            bool first;
            using (var instance = new System.Threading.Mutex(true, @"Local\PlayableWorkbench.FolderHelper", out first))
            {
                if (!first)
                {
                    MessageBox.Show("助手已运行，可右键点击系统托盘中的文件夹助手图标添加工程目录。", Title);
                    return;
                }
                string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                if (docs.Length > 0) helper.Watch(Path.Combine(docs, "试玩工作台工程"));
                helper.tray.Visible = true;
                Application.Run(helper);
            }
#endif
        }
    }

    FolderHelper()
    {
        dispatcher.CreateControl();
        menu.Items.Add("添加工程目录或父目录…", null, (s, e) => {
            using (var dialog = new FolderBrowserDialog {
                Description = "选择工作台工程根目录，或存放多个工程的父目录", ShowNewFolderButton = false })
            {
                if (dialog.ShowDialog() == DialogResult.OK) Watch(dialog.SelectedPath);
            }
        });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出助手", null, (s, e) => ExitThread());
        tray.Text = "试玩工作台 · " + Title;
        tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        tray.ContextMenuStrip = menu;
    }

    static bool Ordinary(string path)
    {
        return (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0;
    }

    void Watch(string path)
    {
        try
        {
            var root = new DirectoryInfo(path);
            if (root.Parent == null || root.FullName.StartsWith(@"\\"))
                throw new IOException("请选择本机工程目录或其父目录。");
            if (watchers.ContainsKey(root.FullName)) return;
            if (!root.Exists) root.Create();
            if (!Ordinary(root.FullName)) throw new IOException("请使用实际目录，不能使用目录链接。");
            var watch = new FileSystemWatcher(root.FullName, "reveal-*.request") {
                IncludeSubdirectories = true, NotifyFilter = NotifyFilters.FileName, SynchronizingObject = dispatcher
            };
            watch.Created += OnRequest;
            watch.EnableRaisingEvents = true;
            watchers.Add(root.FullName, watch);
            var item = new ToolStripMenuItem("停止监听 · " + root.FullName.Replace("&", "&&"));
            menu.Items.Insert(1, item);
            item.Click += (s, e) => {
                watchers.Remove(root.FullName);
                watch.Dispose();
                item.Dispose();
            };
        }
        catch (Exception error) { MessageBox.Show(error.Message, Title); }
    }

    void OnRequest(object sender, FileSystemEventArgs e)
    {
        try
        {
            var watcher = (FileSystemWatcher)sender;
            var file = new FileInfo(e.FullPath);
            var meta = file.Directory;
            var project = meta.Parent;
            if (project == null || meta.Name != ".workbench") return;
            // The configured directory must be this project or its immediate parent.
            if (!String.Equals(project.FullName, watcher.Path, StringComparison.OrdinalIgnoreCase) &&
                (project.Parent == null || !String.Equals(project.Parent.FullName, watcher.Path, StringComparison.OrdinalIgnoreCase))) return;
            Guid nonce;
            var name = Path.GetFileNameWithoutExtension(file.Name);
            if (!name.StartsWith("reveal-", StringComparison.Ordinal) || !Guid.TryParseExact(name.Substring(7), "D", out nonce)) return;
            string manifest = Path.Combine(meta.FullName, "project.json");
            if (!Ordinary(watcher.Path) || !Ordinary(project.FullName) || !Ordinary(meta.FullName) ||
                !File.Exists(manifest) || !Ordinary(manifest) || !file.Exists || !Ordinary(file.FullName) ||
                file.Length != 0 || Math.Abs((DateTime.UtcNow - file.CreationTimeUtc).TotalSeconds) > 3) return;
            var opened = Path.ChangeExtension(file.FullName, ".opened");
            if (File.Exists(opened)) return;
            Process.Start(new ProcessStartInfo(project.FullName) { UseShellExecute = true, Verb = "open" });
            File.Move(file.FullName, opened);
        }
        catch (IOException) { /* Timed out, moved or already handled. */ }
        catch (UnauthorizedAccessException) { }
        catch (System.ComponentModel.Win32Exception error) {
            tray.ShowBalloonTip(3000, Title, error.Message, ToolTipIcon.Warning);
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !disposed)
        {
            disposed = true;
            foreach (var watcher in watchers.Values) watcher.Dispose();
            tray.Visible = false;
            tray.Dispose();
            menu.Dispose();
            dispatcher.Dispose();
        }
        base.Dispose(disposing);
    }
}

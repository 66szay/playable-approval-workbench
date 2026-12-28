using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace PlayableWorkbench
{
    // Executable paths require native selection. Project roots can also come from a WebView file.
    sealed class Preferences
    {
        public string project { get; set; }
        public string entry { get; set; }
        public bool entryOverride { get; set; }
        public string profile { get; set; }
        public bool managedProfile { get; set; }
        public void BindProject(string path)
        {
            project = path;
            entry = profile = inbox = null;
            entryOverride = false;
            managedProfile = false;
            if (path == null || !File.Exists(Path.Combine(path, ".workbench", "project.json"))) return;
            // The companion resolves build.json.entry before the HTML fallback.
            // Only an explicit file selection should override that choice.
            if (File.Exists(Path.Combine(path, "build.json"))) {
                profile = Path.Combine(path, "build.json");
                managedProfile = true;
            }
            inbox = Path.Combine(path, "inbox");
        }
        public string inbox { get; set; }
        public string codex { get; set; }
        public bool auto { get; set; } = true;
        public bool lite { get; set; }
        public Preferences Copy() => (Preferences)MemberwiseClone();

        public static Preferences Read(string file)
        {
            try
            {
                if (File.Exists(file) && new FileInfo(file).Length <= 32768)
                {
                    var saved = new JavaScriptSerializer().Deserialize<Preferences>(File.ReadAllText(file)) ?? new Preferences();
                    // Previous hosts inferred this path whenever the scaffold existed.
                    if (saved.managedProfile && !saved.entryOverride && saved.entry == "index.html")
                        saved.entry = null;
                    return saved;
                }
            }
            catch (Exception) { /* A damaged preference file should not prevent offline editing. */ }
            return new Preferences();
        }

        public void Save(string file)
        {
            var temp = file + ".tmp";
            File.WriteAllText(temp, new JavaScriptSerializer().Serialize(this), new UTF8Encoding(false));
            if (File.Exists(file)) File.Replace(temp, file, null);
            else File.Move(temp, file);
        }

        public void Choose(Form owner, string field, bool clear)
        {
            if (field == "project" || field == "inbox")
            {
                var path = clear ? null : Folder.Pick(owner.Handle, field == "project" ? "选择 Codex 开发目录" : "选择审批 JSON 收件目录");
                if (!clear && path == null) return;
                if (field == "inbox") inbox = path;
                else if (!string.Equals(path, project, StringComparison.OrdinalIgnoreCase))
                {
                    BindProject(path);
                }
                return;
            }
            if (field != "entry" && field != "profile" && field != "codex") return;
            if (field != "codex" && project == null) throw new InvalidOperationException("请先选择开发目录。");
            using (var dialog = new OpenFileDialog())
            {
                dialog.InitialDirectory = project ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                dialog.Filter = field == "entry" ? "试玩入口 (*.html, *.htm)|*.html;*.htm"
                    : field == "codex" ? "Codex 可执行程序 (codex.exe)|codex.exe" : "可信构建配置 (*.json)|*.json";
                dialog.RestoreDirectory = true;
                if (!clear && dialog.ShowDialog(owner) != DialogResult.OK) return;
                var file = clear ? null : Path.GetFullPath(dialog.FileName);
                if (field == "entry")
                {
                    string root = project.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                    if (!clear && !file.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("入口必须在所选开发目录内。");
                    entry = clear ? null : file.Substring(root.Length);
                    entryOverride = !clear;
                }
                if (field == "profile") { profile = file; managedProfile = false; }
                if (field == "codex")
                {
                    if (!clear && !string.Equals(Path.GetFileName(file), "codex.exe", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("请选择可信的 codex.exe 程序。");
                    codex = file;
                }
            }
        }
    }

    // The modern Windows picker supports pasted paths, recent folders and search.
    static class Folder
    {
        [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
        class OpenDialog { }

        [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("42F85136-DB7E-439C-85F1-E4075D135FC8")]
        interface IFileDialog
        {
            [PreserveSig] int Show(IntPtr owner);
            void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex();
            void Advise(); void Unadvise();
            void SetOptions(uint flags); void GetOptions(out uint flags);
            void SetDefaultFolder(); void SetFolder(); void GetFolder(); void GetCurrentSelection();
            void SetFileName(); void GetFileName();
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel(); void SetFileNameLabel();
            void GetResult(out IShellItem result);
        }
        [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE")]
        interface IShellItem
        {
            void BindToHandler(); void GetParent();
            void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string path);
        }
        public static string Pick(IntPtr owner, string title)
        {
            var dialog = (IFileDialog)new OpenDialog();
            IShellItem item = null;
            try
            {
                dialog.GetOptions(out uint flags);
                dialog.SetOptions(flags | 0x20 | 0x40 | 0x800); // pick an existing file-system folder
                dialog.SetTitle(title);
                int status = dialog.Show(owner);
                if (status == unchecked((int)0x800704C7)) return null;
                Marshal.ThrowExceptionForHR(status);
                dialog.GetResult(out item);
                item.GetDisplayName(0x80058000, out string path);
                return Path.GetFullPath(path);
            }
            finally
            {
                if (item != null) Marshal.FinalReleaseComObject(item);
                Marshal.FinalReleaseComObject(dialog);
            }
        }
    }
}

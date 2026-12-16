using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Windows.Forms;

namespace PlayableWorkbench
{
    // Build an ordinary Shell Link with no command interpreter or arguments.
    static class Shortcut
    {
        [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
        class ShellLink { }

        [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellLink
        {
            void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr findData, uint flags);
            void GetIDList(); void SetIDList(); void GetDescription();
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string value);
            void GetWorkingDirectory();
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string value);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int size);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string value);
            void GetHotkey(); void SetHotkey(); void GetShowCmd(); void SetShowCmd();
            void GetIconLocation();
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string value, int index);
            void SetRelativePath(); void Resolve();
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string value);
        }
        static bool TargetsApp(string file)
        {
            var link = (IShellLink)new ShellLink();
            try
            {
                ((IPersistFile)link).Load(file, 0);
                StringBuilder path = new StringBuilder(32767), args = new StringBuilder(32767);
                link.GetPath(path, path.Capacity, IntPtr.Zero, 0);
                link.GetArguments(args, args.Capacity);
                return args.Length == 0 && string.Equals(path.ToString(), Application.ExecutablePath, StringComparison.OrdinalIgnoreCase);
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }

        public static string Create()
        {
#if DESKTOP_QA
            string folder = Path.Combine(Environment.GetEnvironmentVariable("WORKBENCH_QA_HOME"), "桌面");
            Directory.CreateDirectory(folder);
#else
            string folder = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
#endif
            if (string.IsNullOrEmpty(folder) || !Directory.Exists(folder)) throw new IOException("未找到桌面目录。");
            string path = Path.Combine(folder, "试玩工作台 · Codex 协同.lnk");
            if (File.Exists(path))
            {
                if (TargetsApp(path)) return "桌面已有当前版本的快捷方式";
                throw new IOException("桌面已有同名快捷方式，请确认后先将它改名。");
            }
            var link = (IShellLink)new ShellLink();
            try
            {
                link.SetPath(Application.ExecutablePath);
                link.SetArguments("");
                link.SetDescription("试玩审批工作台 · Codex 协同开发");
                link.SetWorkingDirectory(AppDomain.CurrentDomain.BaseDirectory);
                link.SetIconLocation(Application.ExecutablePath, 0);
                ((IPersistFile)link).Save(path, true);
            }
            finally { Marshal.FinalReleaseComObject(link); }
            if (!TargetsApp(path)) throw new IOException("无法验证桌面快捷方式，请检查目录权限。");
            return "已创建桌面快捷方式";
        }
    }
}

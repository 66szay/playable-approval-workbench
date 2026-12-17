using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace PlayableWorkbench
{
    // Only our hidden Node child is assigned, before it receives any settings.
    // Windows reaps its descendants on an abnormal close of this window.
    sealed class OwnedJob : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        struct Limits
        {
            public long PerProcessUserTime, PerJobUserTime;
            public uint Flags;
            public UIntPtr MinWorkingSet, MaxWorkingSet;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
            public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref Limits limit, int size);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);

        readonly SafeFileHandle handle = CreateJobObject(IntPtr.Zero, null);

        public OwnedJob(Process process)
        {
            const uint KillOnJobClose = 0x2000;
            var limit = new Limits { Flags = KillOnJobClose };
            if (handle.IsInvalid || !SetInformationJobObject(handle, 9, ref limit, Marshal.SizeOf(limit))
                || !AssignProcessToJobObject(handle, process.Handle))
            {
                int code = Marshal.GetLastWin32Error();
                handle.Dispose();
                throw new Win32Exception(code, "无法建立独立的协同服务进程组，请检查系统策略。");
            }
        }
        public void Dispose() => handle.Dispose();
    }
}

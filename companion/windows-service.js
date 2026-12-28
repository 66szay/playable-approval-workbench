import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { bounded, check } from './common.js';

// Keep a handle to the original process across the confirmation dialog. A stale
// runtime file, a reused PID or a different listener must never authorize a kill.
const helper = String.raw`
  $ErrorActionPreference = 'Stop'
  $targetId = [int]$env:WB_SERVICE_PID
  $port = [int]$env:WB_SERVICE_PORT
  $target = [Diagnostics.Process]::GetProcessById($targetId)
  $null = $target.Handle

  function Test-WorkbenchListener {
    $proc = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$targetId"
    if ($proc.Name -ne 'node.exe' -or $proc.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId -or
        $proc.CommandLine -notmatch '^\s*(?:"[^"]+"|\S+)\s+(?:"([^"]+)"|([^\s"]+))(?=\s|$)') { return $false }
    # The entry script must be the first argument, never a later path or a string passed to node -e.
    if (($Matches[1] + $Matches[2]) -notmatch '(?:^|[\\/])companion[\\/](start|browser-protocol)\.js$') {
      return $false
    }
    $owner = Invoke-CimMethod -InputObject $proc -MethodName GetOwnerSid
    if ($owner.Sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { return $false }
    $tcp = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter "LocalAddress='127.0.0.1' AND LocalPort=$port AND State=2")
    return $tcp.Count -eq 1 -and $tcp[0].OwningProcess -eq $targetId -and !$target.HasExited
  }

  function Send-WorkbenchInterrupt {
    Add-Type -Namespace Workbench -Name ConsoleControl -MemberDefinition @'
      [DllImport("kernel32.dll")] static extern bool FreeConsole();
      [DllImport("kernel32.dll")] static extern bool AttachConsole(uint id);
      [DllImport("kernel32.dll")] static extern uint GetConsoleProcessList(uint[] ids, uint size);
      [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool ignore);
      [DllImport("kernel32.dll")] static extern bool GenerateConsoleCtrlEvent(uint signal, uint group);
      public static bool Interrupt(uint target, uint self) {
        FreeConsole();
        if (!AttachConsole(target)) return false;
        try {
          // CTRL_C_EVENT is broadcast to the whole console. Never use it in a shared shell.
          uint[] ids = new uint[2];
          return SetConsoleCtrlHandler(IntPtr.Zero, true) && GetConsoleProcessList(ids, 2) == 2 &&
            Array.IndexOf(ids, self) >= 0 && Array.IndexOf(ids, target) >= 0 &&
            GenerateConsoleCtrlEvent(0, 0);
        } finally { FreeConsole(); }
      }
'@
    return [Workbench.ConsoleControl]::Interrupt($targetId, $PID)
  }

  if (!(Test-WorkbenchListener)) { return 'invalid' }
  if ($env:WB_SERVICE_ACTION -eq 'verify') { return 'ok' }
  $sent = $false
  try { $sent = Send-WorkbenchInterrupt } catch {}
  if (($sent -and $target.WaitForExit(8000)) -or $target.HasExited) { return 'ok' }
  if ($env:WB_SERVICE_ACTION -ne 'prompt') { return 'manual' }
  if (!(Test-WorkbenchListener)) { return 'changed' }
  Add-Type -AssemblyName System.Windows.Forms
  $message = "旧服务未正常退出。是否强制结束协同服务进程 $targetId（端口 $port）？这会中断所有连接到该服务的对话和构建，未保存的进度可能丢失。"
  $choice = [Windows.Forms.MessageBox]::Show($message, '试玩工作台 · 强制关闭旧服务', 'YesNo', 'Warning', 'Button2')
  if ($target.HasExited) { return 'ok' }
  if ($choice -ne 'Yes') { return 'cancel' }
  if (!(Test-WorkbenchListener)) { return 'changed' }
  $target.Kill()
  if ($target.WaitForExit(5000)) { return 'ok' }
  return 'failed'
`;

async function run(pid, port, action) {
  check(bounded(pid, 1, 0x7fffffff) && bounded(port, 1, 65535), '本机协同服务的进程号或端口无效。');
  check(process.platform === 'win32', '旧服务控制仅适用于 Windows。');
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let result;
  try {
    const { stdout } = await promisify(execFile)(exe, ['-NoProfile', '-NonInteractive', '-STA', '-Command', helper], {
      windowsHide: true,
      timeout: action === 'prompt' ? 180000 : 25000,
      env: { ...process.env, WB_SERVICE_PID: pid, WB_SERVICE_PORT: port, WB_SERVICE_ACTION: action },
    });
    result = stdout.trim();
  } catch {
    throw Error('Windows 无法检查或控制协同服务，请重新检测服务状态。');
  }
  const errors = {
    invalid: '本机监听进程与当前用户的工作台协同服务不匹配，未关闭任何程序。',
    changed: '服务已停止监听或端口已变更，未强制关闭，请重新检测。',
    manual: '无法安全发送 Ctrl+C 或旧服务未退出，请在服务窗口手动停止。',
    cancel: '已取消强制关闭旧服务。',
  };
  check(result === 'ok', errors[result] || '未能确认旧服务已退出，请重新检测。');
}

export function verifyListener(pid, port) {
  return run(pid, port, 'verify');
}

export function stopLegacy(pid, port, { allowForcePrompt = true } = {}) {
  return run(pid, port, allowForcePrompt ? 'prompt' : 'interrupt');
}

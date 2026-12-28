// The URL handler runs Node directly. Only explicit local commands can change
// preferences or register a handler. No URL is ever forwarded to a shell.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, win32 } from 'node:path';
import { check, digest, privateFolder } from './common.js';
import { defaultData, install, loadRelease } from './project.js';
import { controlRequest, stopBrowserService } from './service-control.js';

const settings = 'browser-project.json';

export function protocolCommand(node, script) {
  for (const path of [node, script]) {
    check(/^[a-z]:\\/i.test(path) && !/[%"\x00-\x1f]/.test(path), '请把工作台放在不含 % 的本机目录');
  }
  return '"' + node + '" "' + script + '" protocol "%1"';
}

// Fixed scripts use .NET for lossless Unicode paths even on non-Chinese Windows.
function powershell(script, env = {}) {
  const exe = win32.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
    env: { ...process.env, ...env },
    windowsHide: true,
    shell: false,
    encoding: 'utf8',
  });
  check(result.status === 0, result.stderr?.trim() || '无法运行 Windows PowerShell。可直接启动协同服务。');
  return result.stdout.trim();
}

function registration(action) {
  const message = powershell(
    String.raw`
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $name = 'playable-workbench'
    $path = 'Software\Classes\' + $name
    $owner = 'PlayableWorkbench.Browser.v1'
    $root = [Microsoft.Win32.Registry]::CurrentUser
    $existing = $root.OpenSubKey($path)
    if ($existing) {
      $cmd = $existing.OpenSubKey('shell\open\command')
      if ($existing.GetValue('WorkbenchOwner') -ne $owner -or !$cmd -or
          $cmd.GetValue('') -ne $existing.GetValue('WorkbenchCommand')) {
        throw '此协议由其他程序管理或已被修改，未做更改。'
      }
      if ($env:WB_ACTION -eq 'remove' -and $cmd.GetValue('') -ne $env:WB_COMMAND) {
        throw '此协议已指向其他位置，请从已启用的工作台目录移除。'
      }
      $cmd.Close()
      $existing.Close()
    }
    if ($env:WB_ACTION -eq 'remove') {
      if ($existing) { $root.DeleteSubKeyTree($path) }
      '当前目录的一键启动已移除。'
      exit
    }
    if (!$existing -and [Microsoft.Win32.Registry]::ClassesRoot.OpenSubKey($name)) {
      throw '系统中已存在同名协议，未做更改。'
    }
    $handler = $root.CreateSubKey($path)
    $handler.SetValue('', 'URL:Playable Workbench')
    $handler.SetValue('WorkbenchOwner', $owner)
    $handler.SetValue('WorkbenchCommand', $env:WB_COMMAND)
    $handler.CreateSubKey('shell\open\command').SetValue('', $env:WB_COMMAND)
    $handler.SetValue('URL Protocol', '')
    $handler.Close()
    '已为当前用户启用一键启动。'
    `,
    { WB_ACTION: action, WB_COMMAND: protocolCommand(process.execPath, import.meta.filename) },
  );
  console.log(message);
}

function pickProject() {
  return powershell(`
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Windows.Forms
    $choice = [Windows.Forms.MessageBox]::Show(
      '选择「是」绑定源码目录，选择「否」恢复工程首页。取消会保留当前设置。',
      '试玩工作台 · 开发目录', 'YesNoCancel', 'Question')
    if ($choice -eq 'No') { 'demo' }
    if ($choice -eq 'Yes') {
      $picker = [Windows.Forms.FolderBrowserDialog]::new()
      $picker.Description = '选择允许 Codex 协同开发的源码目录'
      $picker.ShowNewFolderButton = $false
      if ($picker.ShowDialog() -eq 'OK') { $picker.SelectedPath }
      $picker.Dispose()
    }
  `);
}

function confirmService(action, pid, legacy) {
  const title = action === 'stop' ? '关闭旧服务' : '刷新服务';
  const effect = action === 'stop' ? '关闭本机协同服务' : '关闭当前服务并用此目录的版本重新启动';
  const warning = legacy ? '旧版无法自动检查任务，继续可能中断正在执行的对话或导出。' :
    '正在执行对话或候选任务时，服务会拒绝关闭。';
  return powershell(
    "Add-Type -AssemblyName System.Windows.Forms\n" +
    "[Windows.Forms.MessageBox]::Show($env:WB_TEXT, $env:WB_TITLE, 'YesNo', 'Warning', 'Button2')",
    {
      WB_TITLE: '试玩工作台 · ' + title,
      WB_TEXT: '确认' + effect + '？（端口 43127，进程 ' + pid + '）\n\n' +
        '所有已连接的工程都会断开。请先保存其他对话的草稿和附件。' + warning +
        '\n\n仅在你主动发起操作时选择「是」。',
    },
  ) === 'Yes';
}

function directory(path) {
  check(
    typeof path === 'string' &&
      isAbsolute(path) &&
      (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(path)),
    '请选择本机开发目录。',
  );
  check(existsSync(path) && statSync(path).isDirectory(), '开发目录不存在，请重新绑定或恢复工程首页。');
  return realpathSync(path);
}

export function launchOptions(
  args,
  { dataDir = defaultData, register = registration, pick = pickProject } = {},
) {
  const [action, value] = args;
  const options = ['--port', '43127', '--browser'];
  const file = join(dataDir, settings);
  if (action === 'protocol') {
    check(args.length === 2 && typeof value === 'string', '工作台启动链接无效。');
    const prefix = 'playable-workbench://connect/';
    if (value.startsWith(prefix)) {
      // Only a fixed-length challenge crosses the OS boundary. Its one-time
      // verifier stays in the requesting page, even during a cold start.
      const challenge = value.slice(prefix.length);
      check(digest(challenge), '工作台启动链接无效。');
      options.push('--challenge', challenge);
    } else {
      // Only previous releases use these exact, edition-specific URLs.
      check(['playable-workbench://open/full', 'playable-workbench://open/lite'].includes(value),
        '工作台启动链接无效。');
      options.unshift('--open');
      if (value.endsWith('/lite')) options.push('--lite');
    }
  } else if (action === 'start' && args.length <= 2) {
    if (value) return [...options, '--project', directory(value)];
  } else if (action === 'bind' && args.length === 1) {
    const choice = pick();
    if (choice) {
      const project = choice === 'demo' ? null : directory(choice);
      privateFolder(dataDir);
      const tmp = file + '.' + process.pid;
      writeFileSync(tmp, JSON.stringify({ project }), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, file);
      console.log('下次启动使用 ' + (project || '工程首页') + '。保存工作后可双击「刷新服务.cmd」。');
    }
    return;
  } else {
    check(args.length === 1 && ['enable', 'remove'].includes(action), '启动参数无效。');
    register(action);
    return;
  }
  if (existsSync(file)) {
    const { project } = JSON.parse(readFileSync(file, 'utf8'));
    if (project !== null) options.push('--project', directory(project));
  }
  return options;
}

async function run(args) {
  const control = controlRequest(args);
  if (!control) return launchOptions(args);
  const { action, challenge } = control;
  let options;
  if (action === 'restart') {
    // Validate the new installation and binding while the old one still runs.
    loadRelease();
    options = launchOptions(challenge ? ['protocol', 'playable-workbench://connect/' + challenge] : ['start']);
  }
  if (!await stopBrowserService(action, { confirm: confirmService })) {
    console.log('已取消。');
    return;
  }
  console.log(options ? '正在启动新版协同服务…' : '本机协同服务已关闭。');
  return options;
}

if (import.meta.main) {
  try {
    check(process.platform === 'win32', '一键启动适用于 Windows。其他系统请使用 npm run collab。');
    process.chdir(install);
    const args = await run(process.argv.slice(2));
    if (args) {
      process.argv = [process.execPath, join(install, 'companion', 'start.js'), ...args];
      await import('./start.js');
    }
  } catch (error) {
    console.error('工作台启动器 · ' + error.message);
    process.exitCode = 1;
    if (process.argv[2] === 'protocol' && /^playable-workbench:\/\/(stop|restart)\//.test(process.argv[3])) {
      powershell("Add-Type -AssemblyName System.Windows.Forms\n" +
        "[Windows.Forms.MessageBox]::Show($env:WB_TEXT, '试玩工作台 · 协同服务', 'OK', 'Warning')",
        { WB_TEXT: error.message });
    }
  }
}

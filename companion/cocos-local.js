// Trusted, fixed workbench bootstrap. The game cannot supply a command, URL or runtime.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { check, projectFile, sha } from './common.js';
import { launcher, localVersion } from './cocos-contract.js';

export function localBinding(project) {
  if (!project?.managed || !project.canEdit || project.demo || project.entry !== 'index.html') return null;
  const file = projectFile(project.root, '.workbench/project.json', true);
  if (!existsSync(file) || statSync(file).size > 48 * 1024 ** 2) return null;
  const doc = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (doc.engine !== 'cocos' || doc.cocosLocal !== localVersion) return null;
  check(!doc.archived && (!project.workbenchId || doc.id === project.workbenchId), 'Cocos 工程绑定已变化，请重新连接');
  const source = launcher(doc.id);
  const path = projectFile(project.root, 'CocosLocal.ps1');
  check(statSync(path).size <= 16384 && readFileSync(path, 'utf8') === source,
    'Cocos 启动文件与本版工作台不一致，已保留现场。请核对工程和工作流版本。');
  return {id: doc.id, source};
}

export const localInstructions =
  '本工程使用 Cocos Creator 3.8.8 标准 TS 及本地构建，工具环境已由工作台准备。' +
  '仅从 assets 和 settings 源文件增量开发，保留编辑器修改、.meta 和序列化引用。' +
  '在工程目录用 powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\\CocosLocal.ps1 -Action status 核对版本。' +
  '修改后用同一命令换成 -Action build -Parent 当前版本ID -Title "中文改动说明"，自动导入、复验和工作台留版。' +
  '从 build/web-mobile.zip 交付正式构建，根 index.html 仅供工作台预览。严禁直接改写入口、还原空白场景或重复登记。';

export async function prepareLocal(project, binding, options = {}) {
  check(process.platform === 'win32', '当前自动安装支持 Windows x64。');
  // Browsers mark File System Access writes as Internet downloads. Trust only the
  // exact workbench-generated launcher for this project, never arbitrary scripts.
  const verify = [
    "$ErrorActionPreference='Stop'",
    "$item=Get-Item -LiteralPath (Join-Path $env:WB_COCOS_ROOT 'CocosLocal.ps1')",
    "if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ne '" + sha(binding.source) + "') {throw 'Unexpected launcher'}",
    "if (Get-Item -LiteralPath $item.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue) {Unblock-File -LiteralPath $item.FullName}",
  ].join('\n');
  const code = verify + '\n' + "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n& {\n" + binding.source +
    "\n} -Action prepare -Project $env:WB_COCOS_ROOT" + (options.isolated ? ' -Isolated' : '') +
    (options.offline ? ' -Offline' : '');
  const exe = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const env = { ...process.env, WB_COCOS_ROOT: project.root };
  // A PowerShell 7 parent can leak incompatible module paths to Windows PowerShell.
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  env.PSModulePath = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules');
  delete env.V2_WORKBENCH;
  if (options.isolated && options.testHome) env.LOCALAPPDATA = options.testHome;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')], {
      cwd: process.env.SystemRoot, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '', errors = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { output = (output + chunk).slice(-10000); });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { errors = (errors + chunk).slice(-6000); });
    child.once('error', reject);
    child.once('close', (status) => {
      if (status === 0) return resolve(output);
      const detail = errors.replace(/<[^>]+>|_x000[DA]_/gi, ' ').replace(/\s+/g, ' ').trim();
      reject(Error('Cocos 自动准备未完成，已保留文件。请检查网络和磁盘后重试。' + (detail || output).slice(-420)));
    });
  });
  const row = JSON.parse(result.trim().split(/\r?\n/).pop());
  check(row.status === 'ready' && row.id === binding.id && localBinding(project)?.id === binding.id,
    '准备期间 Cocos 绑定发生变化，请重新核对工程');
  return row;
}

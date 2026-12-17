import { spawnSync } from 'node:child_process';
import { join, delimiter, resolve, isAbsolute } from 'node:path';
import { readdirSync, statSync, realpathSync } from 'node:fs';
import { check } from './common.js';

// Explorer, npm and the Codex desktop app can have different PATH values.
// Use the running desktop build when known, then the newest healthy install.
export function desktopCandidates(local, active) {
  if (!local || !isAbsolute(local)) return [];
  const root = join(local, 'OpenAI', 'Codex', 'bin');
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const paths = entries
    .filter((d) => d.isDirectory() && !d.isSymbolicLink() && /^[\w.-]+$/.test(d.name))
    .map((d) => join(root, d.name, 'codex.exe'))
    .filter((file) => {
      try {
        return statSync(file).isFile() && realpathSync(file).toLowerCase() === resolve(file).toLowerCase();
      } catch {
        return false;
      }
    });
  return paths.sort((a, b) => Number(isActive(b)) - Number(isActive(a)));
  function isActive(p) {
    return active && p.toLowerCase() === active.toLowerCase();
  }
}
export function newer(a, b) {
  const parts = (s) => (s.match(/\d+(?:\.\d+)+/)?.[0] || '0').split('.').map(Number);
  const l = parts(a.version),
    r = parts(b.version);
  for (let i = 0; i < Math.max(l.length, r.length); i++) {
    const diff = (r[i] || 0) - (l[i] || 0);
    if (diff) return diff;
  }
  return 0;
}
export function codexBinary(preference, running) {
  const win = process.platform === 'win32';
  const name = win ? 'codex.exe' : 'codex';
  const seen = new Set();
  function probe(file, source) {
    const binary = resolve(file);
    if (seen.has(binary)) return;
    seen.add(binary);
    try {
      if (!statSync(binary).isFile()) return;
      const info = spawnSync(binary, ['--version'], {
        windowsHide: true,
        shell: false,
        encoding: 'utf8',
        timeout: 5000,
        maxBuffer: 16384,
      });
      if (info.status !== 0 || !/^codex(?:-cli)?\s+\d+\.\d+/i.test(info.stdout?.trim())) return;
      return { binary, version: info.stdout.trim().split(/\r?\n/)[0], source };
    } catch {
      return;
    }
  }
  if (preference) {
    check(isAbsolute(preference), '请提供 Codex 程序的绝对路径');
    return (
      probe(preference, '手动指定') || { error: '无法运行所选的 Codex 程序。请在协同设置中恢复自动识别。' }
    );
  }
  if (win) {
    const valid = [];
    for (const file of desktopCandidates(process.env.LOCALAPPDATA, running)) {
      const found = probe(file, '桌面 Codex');
      if (!found) continue;
      if (file.toLowerCase() === running?.toLowerCase()) return found;
      valid.push(found);
    }
    if (valid.length) return valid.sort(newer)[0];
  }
  const npm = [];
  for (const folder of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const found = probe(join(folder, name), '系统 PATH');
    if (found) return found;
    if (win) {
      const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
      const base = join(
        folder,
        'node_modules',
        '@openai',
        'codex',
        'node_modules',
        '@openai',
        'codex-win32-' + process.arch,
        'vendor',
        arch + '-pc-windows-msvc',
      );
      npm.push(join(base, 'bin', name), join(base, 'codex', name));
    }
  }
  for (const file of npm) {
    const found = probe(file, 'npm CLI');
    if (found) return found;
  }
  return { error: '未找到 Codex。请安装并登录桌面 Codex，或在协同设置里选择 codex.exe。' };
}

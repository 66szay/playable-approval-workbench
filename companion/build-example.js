// A tiny, deterministic build for the private practice copy. Do not execute
// project code or follow links outside the selected project.
import { existsSync, readFileSync, lstatSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { check, projectFile, id, limit } from './common.js';
const dir = process.cwd();
const entry = projectFile(dir, 'approval-demo.html');
const source = projectFile(dir, 'source.html');
check(
  lstatSync(entry).isFile() && lstatSync(source).isFile() && lstatSync(source).size <= limit.html,
  '积分练习的文件缺失或过大',
);
const bytes = readFileSync(source);
const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
check(/<html\b/i.test(text) && /<body\b/i.test(text), '练习源码需要完整 HTML');
const temp = join(dir, id('build') + '.tmp');
try {
  writeFileSync(temp, bytes, { flag: 'wx' });
  renameSync(temp, entry);
} finally {
  if (existsSync(temp)) unlinkSync(temp);
}

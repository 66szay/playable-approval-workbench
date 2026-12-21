// Private, line-delimited control pipe owned by the desktop window.
// No application command, executable or path comes from a web message.
import { createInterface } from 'node:readline';
import { startService } from './service.js';
import { clip } from './common.js';

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
let service,
  stopping = false;
function output(value) {
  process.stdout.write(JSON.stringify(value) + '\n');
}
function ready() {
  const link = new URL(service.link());
  output({
    type: 'ready',
    origin: service.origin,
    key: new URLSearchParams(link.hash.slice(1)).get('pair'),
    inbox: service.project.inbox,
    output: service.project.output,
    projectId: service.project.id,
  });
}
async function stop() {
  if (stopping) return;
  stopping = true;
  lines.close();
  process.stdin.unref();
  if (service) await service.close();
}
process.stdout.on('error', () => stop().catch(() => {}));
process.once('SIGTERM', () => stop().catch(() => {}));
try {
  for await (const line of lines) {
    const request = JSON.parse(line);
    if (request.type === 'stop') break;
    if (request.type === 'pair' && service) {
      ready();
      continue;
    }
    if (request.type !== 'start' || service) throw Error('桌面服务请求无效');
    const { project, entry, profile, inbox, codex, runningCodex, dataDir } = request;
    service = await startService({
      project,
      entry,
      profile,
      managedProfile: request.managedProfile === true,
      inbox,
      codex,
      runningCodex,
      dataDir,
      desktop: true,
      port: 0,
    });
    if (stopping) {
      await service.close();
      break;
    }
    ready();
  }
} catch (error) {
  if (!stopping) output({ type: 'error', message: clip(error?.message || '本机协同服务启动失败', 500) });
  process.exitCode = 1;
} finally {
  await stop();
}

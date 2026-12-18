import { writeKey, transaction } from '../storage/database.js';
import { saveChannelFile } from '../storage/exports.js';
import { download } from '../ui/dom.js';
import { hash } from '../knowledge/zip.js';
import { buildForm } from './presets.js';

const prefix = 'forward-task-v1-';
export const remember = (job) => writeKey('settings', prefix + job.localId, job);
export const forget = (job) => writeKey('settings', prefix + job.localId, undefined);

export async function history() {
  const items = await transaction(['settings'], 'readonly', (get) =>
    get('settings').getAll(IDBKeyRange.bound(prefix, prefix + '\uffff')),
  );
  return items
    .sort((a, b) => b.time - a.time)
    .map((job) => {
      if (job.state === 'posting') job.state = 'unknown';
      if (['queued', 'running', 'saving'].includes(job.state)) job.state = 'paused';
      return job;
    });
}

export function newTask(input, preset, signature) {
  return {
    localId: crypto.randomUUID(),
    time: Date.now(),
    signature,
    sourceName: input.file.name,
    sourceHash: input.sha256,
    packageName: input.packageName,
    engine: preset.engine,
    presetId: preset.id,
    presetName: preset.name,
    presetHash: preset.digest,
    channels: [...preset.config.selectedChannels],
    state: 'posting',
    id: '',
    files: [],
  };
}

export const statuses = {
  posting: '提交中',
  unknown: '提交结果待核对',
  queued: '排队中',
  running: '打包中',
  saving: '下载中',
  paused: '等待继续',
  failed: '打包失败',
  partial: '待补下载',
  saved: '已保存',
  browser: '已发起下载',
};

export async function executeTask({ job, client, initial, dir, signal, update, checkpoint }) {
  // Only initial submissions have a source. A resume can never perform a POST.
  const state = async (name, detail = '') => {
    job.state = name;
    job.detail = detail;
    update();
    await checkpoint(job);
  };
  try {
    if (initial) {
      const { file, preset, password } = initial;
      const form = buildForm(preset, file, job.packageName, password);
      await state('posting');
      signal.throwIfAborted();
      const created = await client.submit(form, signal);
      job.id = created.id;
      await state('queued');
    }
    if (!job.id) throw Error('没有任务编号，请在打包网页核对');
    if (!job.files.length) {
      const result = await client.wait(
        job.id,
        (info) => {
          if (info.status === 'done') return;
          job.state = info.status;
          job.detail = [info.queuePosition ? '第 ' + info.queuePosition + ' 位' : '', info.stageMessage]
            .filter(Boolean)
            .join(' · ');
          update();
        },
        signal,
      );
      job.files = result.outputs.map(({ name, size }) => ({ name, size }));
    }
    await state('saving');
    if (!dir) {
      const blob = await client.download(job.id, null, signal);
      const name = job.packageName.replace(/\.zip$/i, '') + '.zip';
      const sha256 = await hash(await blob.arrayBuffer());
      signal.throwIfAborted();
      download(name, blob, 'application/zip');
      job.archive = { name, size: blob.size, sha256 };
      await state('browser', '请在浏览器下载列表核对 ' + name);
      return;
    }
    for (const file of job.files) {
      if (file.path) continue;
      signal.throwIfAborted();
      const n = job.files.filter((out) => out.path).length;
      job.detail = n + ' / ' + job.files.length + ' · ' + file.name;
      update();
      try {
        const blob = await client.download(job.id, { name: file.name, size: file.size }, signal);
        const sha256 = await hash(await blob.arrayBuffer());
        signal.throwIfAborted();
        const path = await saveChannelFile(dir, job.packageName, file.name, blob);
        Object.assign(file, { size: blob.size, sha256, path: dir.name + '/' + path });
        delete file.error;
      } catch (e) {
        // The client has exhausted its retries. Notify the queue before it submits another source.
        if (signal.aborted || e.code === 'AUTH' || e.status === 429) throw e;
        file.error = e.message;
      }
      await checkpoint(job);
    }
    const failed = job.files.filter((file) => !file.path);
    if (failed.length) await state('partial', failed.length + ' 份未保存 · ' + failed[0].error);
    else await state('saved', job.files.length + ' 份产物 · 渠道验收待确认');
  } catch (e) {
    if (e.code === 'SUBMIT_UNKNOWN') await state('unknown', e.message);
    else if (!job.id || e.code === 'JOB_FAILED') await state('failed', e.message);
    else
      await state(
        job.files.length ? 'partial' : 'paused',
        signal.aborted ? '已停止本地等待，可继续原任务' : e.message,
      );
    return e;
  }
}

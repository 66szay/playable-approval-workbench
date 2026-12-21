import { element, download } from '../ui/dom.js';
import { createForwardClient } from './client.js';
import { executeTask, history, forget, remember, newTask, statuses } from './jobs.js';
import { fingerprint } from './plan.js';

const finished = (job) => ['saved', 'browser', 'failed'].includes(job.state);
const canResume = (job) => job.id && !finished(job);
const $ = (key) => document.getElementById('ch-' + key);

function action(label, run, disabled) {
  const button = element('button', '', label);
  button.type = 'button';
  button.onclick = run;
  button.disabled = disabled;
  return button;
}
function row(job, busy, resume, remove) {
  const item = element('div', 'ch-job');
  item.dataset.state = job.state;
  item.dataset.finished = String(job.state === 'saved' || job.state === 'browser');
  item.dataset.error = String(['paused', 'failed', 'partial', 'unknown'].includes(job.state));
  const head = element('div', 'ch-line');
  head.append(element('strong', '', job.packageName), element('span', 'ch-phase', statuses[job.state]));
  if (canResume(job))
    head.append(action(job.files.length ? '补下载' : '继续查询', () => resume(job, false), busy));
  if (job.id && job.state !== 'failed') head.append(action('下载 ZIP', () => resume(job, true), busy));
  item.append(head);
  const label = [new Date(job.time).toLocaleString(), job.presetName, job.id ? '任务 ' + job.id : ''].filter(
    Boolean,
  );
  item.append(element('div', 'ch-meta', label.join(' · ')));
  if (job.detail) item.append(element('p', '', job.detail));
  const details = element('details');
  const lines = job.sourceName
    ? [
        '源件  ' + job.sourceName,
        'SHA-256  ' + job.sourceHash,
        '预设  ' + job.presetId,
        'SHA-256  ' + job.presetHash,
        '渠道  ' + job.channels.join(' / '),
      ]
    : ['任务  ' + job.id];
  for (const output of job.files)
    lines.push(
      (output.path || output.name) +
        '  ' +
        (output.size ?? '—') +
        ' B  ' +
        (output.error || output.sha256 || ''),
    );
  if (job.archive) lines.push(job.archive.name + '  ' + job.archive.size + ' B');
  details.append(
    element('summary', '', '文件与指纹'),
    element('div', 'ch-log', lines.join('\n')),
    action('移除记录', () => remove(job), busy),
    action(
      '导出任务记录',
      () => download(job.packageName + '-渠道记录.json', JSON.stringify(job, null, 2), 'application/json'),
      false,
    ),
  );
  details.open = $('jobs').querySelector('[data-job="' + job.localId + '"] details')?.open || false;
  item.dataset.job = job.localId;
  item.append(details);
  return item;
}

export function mountTasks({ destination, prepare, message, lock, warnStorage, credentials }) {
  let jobs = [],
    controller,
    restored = false;
  async function refresh() {
    try {
      const saved = await history();
      const byId = new Map(jobs.map((job) => [job.localId, job]));
      for (const job of saved) if (!byId.has(job.localId)) byId.set(job.localId, job);
      jobs = [...byId.values()].sort((a, b) => b.time - a.time);
    } catch {
      warnStorage();
    }
    restored = true;
    update();
  }
  async function remove(job) {
    if (controller || !confirm('移除此条本机记录？不会取消线上任务或删除文件。')) return;
    try {
      await forget(job);
    } catch {
      warnStorage();
    }
    jobs = jobs.filter((entry) => entry !== job);
    update();
  }
  function update() {
    const busy = !!controller;
    $('fetch').disabled = busy;
    $('activity').hidden = !jobs.length;
    $('reset').disabled = busy || !jobs.some((j) => finished(j) || j.state === 'unknown');
    $('jobs').replaceChildren(...jobs.map((job) => row(job, busy, resume, remove)));
    const pending = jobs.filter((j) => !finished(j)).length;
    $('summary').textContent = busy
      ? '正在处理渠道任务…'
      : pending
        ? pending + ' 项待处理'
        : jobs.length
          ? jobs[0].packageName + ' · ' + statuses[jobs[0].state]
          : '需联网';
  }
  async function checkpoint(job) {
    try {
      await remember(job);
    } catch {
      warnStorage();
    }
  }
  async function run(task) {
    if (controller) return;
    controller = new AbortController();
    const signal = controller.signal;
    lock(true);
    $('stop').hidden = false;
    update();
    try {
      const client = createForwardClient(task === start ? credentials() : undefined);
      await task({ client, signal, update, checkpoint });
    } catch (e) {
      message(signal.aborted ? '已停止本地等待。已提交的任务仍可能在服务端执行。' : e.message, true);
    } finally {
      controller = null;
      lock(false);
      $('stop').hidden = true;
      update();
    }
  }
  async function resume(job, archive) {
    await run(async (ctx) => {
      const dir = archive || !job.engine ? null : await destination();
      message('正在处理原任务 ' + job.id + '，不会再次上传。');
      // A separate ZIP cannot complete or invalidate a directory checkpoint.
      if (
        !dir &&
        (finished(job) || job.state === 'partial' || job.files.some((file) => file.path || file.error))
      ) {
        const copy = structuredClone(job);
        const error = await executeTask({ ...ctx, dir, job: copy, checkpoint: async () => {} });
        if (error) throw error;
        job.archive = copy.archive;
        await checkpoint(job);
        message(copy.detail);
        return;
      }
      await executeTask({ ...ctx, dir, job });
      message(
        job.packageName + ' · ' + statuses[job.state] + ' · ' + job.detail,
        !['browser', 'saved'].includes(job.state),
      );
    });
  }
  async function start(ctx) {
    const submitOnly = $('submit-only').checked;
    message('正在检查源件、预设和下载权限…');
    const { inputs, preset, dir, saveBinding } = await prepare(ctx.signal);
    const signatures = await Promise.all(inputs.map((input) => fingerprint(input, preset)));
    if (new Set(signatures).size !== inputs.length) throw Error('同批源文件重复，请移除重复项后提交。');
    const submit = async (acquired) => {
      if (!acquired) throw Error('其他工作台正在提交相同的任务，请先检查记录。');
      if (!restored || navigator.locks) await refresh();
      const duplicates = jobs.filter((job) => signatures.includes(job.signature) && job.state !== 'failed');
      ctx.signal.throwIfAborted();
      if (
        duplicates.length &&
        !confirm('已找到相同源文件、引擎和预设的任务，可以在记录中补下载。仍要重新打包吗？')
      )
        throw Error('已取消本次提交。');
      await saveBinding();
      let count = 0,
        done = 0;
      for (const [i, input] of inputs.entries()) {
        ctx.signal.throwIfAborted();
        const job = newTask(input, preset, signatures[i]);
        jobs.unshift(job);
        count++;
        message('正在处理 ' + count + ' / ' + inputs.length + ' · ' + job.packageName);
        const err = await executeTask({
          ...ctx,
          job,
          dir,
          initial: { file: input.file, preset, submitOnly },
        });
        if (['submitted', 'saved', 'browser'].includes(job.state)) done++;
        if (
          ctx.signal.aborted ||
          err?.code === 'SUBMIT_UNKNOWN' ||
          err?.code === 'AUTH' ||
          [401, 403, 429].includes(err?.status)
        )
          break;
      }
      const pending = inputs.length - count;
      const text =
        done +
        ' / ' +
        inputs.length +
        (submitOnly ? ' 项已提交' : dir ? ' 项已保存' : ' 项已发起下载') +
        (count > done ? '，' + (count - done) + ' 项请检查任务记录' : '') +
        (pending ? '，其余 ' + pending + ' 项未提交' : '');
      message(text, done !== inputs.length);
    };
    if (navigator.locks)
      await navigator.locks.request(
        'channel-batch-' + signatures.slice().sort().join('-'),
        { ifAvailable: true },
        submit,
      );
    else await submit(true);
  }
  $('fetch').onclick = () => {
    if (controller) return;
    const id = $('job-id').value.trim();
    if (!/^[a-z0-9_-][a-z0-9_.-]{0,254}$/i.test(id) || id.endsWith('.'))
      return message('请填写有效的任务编号。', true);
    let job = jobs.find((entry) => entry.id === id);
    if (!job) {
      job = {
        id,
        localId: crypto.randomUUID(),
        time: Date.now(),
        state: 'paused',
        packageName: 'channels-' + id.slice(0, 60),
        files: [],
      };
      jobs.unshift(job);
    }
    resume(job, true);
  };
  $('submit').onclick = () => run(start);
  $('stop').onclick = () => controller?.abort();
  $('reset').onclick = async () => {
    if (controller || !confirm('清除本机已结束及提交结果不明的记录？不会删除文件或取消线上任务。')) return;
    const remove = jobs.filter((j) => finished(j) || j.state === 'unknown');
    try {
      await Promise.all(remove.map(forget));
      jobs = jobs.filter((j) => !remove.includes(j));
      update();
    } catch {
      warnStorage();
    }
  };
  return {
    refresh,
    get busy() {
      return !!controller;
    },
  };
}

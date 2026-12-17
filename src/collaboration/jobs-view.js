import { $, download } from '../ui/dom.js';
import { el, box, states, shown, time, short, toggle, field } from './elements.js';
import { planEditor } from './plan-editor.js';

export function createJobsView({ ui, api, refresh, state, sync, current, load, switchView, notice }) {
  const { btn, open, close, dialog } = ui;
  let displayed;
  const alive = ['planned', 'waiting', 'queued', 'running'];
  const done = (j) => !alive.includes(j.state);
  const actions = (j) =>
    box(
      'co-actions',
      btn(
        j.state === 'waiting' ? '核对并确认' : j.state === 'succeeded' ? '查看产物' : '查看详情',
        () => show(j.id),
        j.state === 'waiting' ? 'accent' : '',
      ),
      ...(!done(j) ? [btn('取消任务', () => cancel(j.id), 'co-link')] : []),
    );
  async function cancel(jobId) {
    await api('cancel', { jobId });
    if (displayed === jobId && dialog.open) close();
    await refresh();
  }
  async function ensure() {
    const data = state();
    if (current()) {
      const snapshotId = await sync.sync(true);
      await refresh();
      if (!snapshotId || state().snapshot?.id !== snapshotId) throw Error('请同步当前包后重试');
    } else if (!data.snapshot || data.dirty) throw Error('请先导入试玩并等待加载完成');
    return state().snapshot;
  }
  function render() {
    const jobs = state().jobs;
    const pending = jobs.filter((j) => j.state === 'waiting');
    $('co-job-count').textContent = pending.length || '';
    $('co-build').hidden = !state().project.canBuild;
    const list = $('co-task-list');
    const cards = jobs.map((j) => {
      const row = box('co-row', el('strong', states[j.state]), el('small', time(j.updatedAt)));
      const headline = el('div', j.name + ' · ' + j.count + ' 份');
      const sub = el('p', j.error || j.progress.phase || j.outputNames.join('、'));
      const card = box('co-card', row, headline, sub);
      if (j.state === 'running')
        card.append(el('small', j.progress.done + ' / ' + j.progress.total + ' 份已检查'));
      card.append(actions(j));
      card.dataset.tone = j.state === 'succeeded' ? 'ok' : j.state === 'waiting' || j.error ? 'warn' : '';
      card.dataset.job = j.id;
      card.dataset.state = j.state;
      return card;
    });
    const grant = state().grant;
    if (grant)
      cards.unshift(
        box(
          'co-card',
          el('strong', '临时授权 · 余 ' + grant.remaining + ' 次'),
          el('p', '截止 ' + time(grant.expires) + ' · ' + grant.sources.join('、')),
          el(
            'pre',
            Object.entries(grant.bounds)
              .map(([key, v]) => key + '　' + v.min + ' ～ ' + v.max)
              .join('\n'),
          ),
          btn('撤销临时授权', async () => {
            await api('revoke');
            await refresh();
          }),
        ),
      );
    if (!cards.length)
      cards.push(el('p', '尚无导出任务。先选择试玩，添加同类包或设置多个参数方案。', 'co-muted'));
    list.replaceChildren(...cards);
  }
  async function start() {
    const snapshot = await ensure();
    planEditor({
      ui,
      snapshot,
      submit: async (data) => {
        if (current() && (await sync.sync(true)) !== data.snapshotId)
          throw Error('当前试玩已改变。请重新设置导出方案。');
        const j = await api('plan', data);
        switchView('jobs');
        await show(j.id);
      },
    });
  }
  async function build() {
    const snapshot = await ensure();
    const j = await api('build', { snapshotId: snapshot.id });
    switchView('jobs');
    await show(j.id);
  }
  function offerGrant(plan, children) {
    if (plan.kind !== 'batch' || plan.options.length !== 1 || plan.snapshotId !== state().snapshot?.id)
      return () => undefined;
    const entries = Object.entries(plan.options[0].values);
    const params = state().snapshot.parameters;
    if (!entries.length || entries.length > 8) return () => undefined;
    const inputs = [];
    for (const [key, value] of entries) {
      const f = params.find((f) => f.path === key);
      if (![value, f?.options?.min, f?.options?.max].every(Number.isFinite)) return () => undefined;
      const min = field('最小值', String(value)),
        max = field('最大值', String(value));
      min.control.type = max.control.type = 'number';
      min.control.step = max.control.step = 'any';
      inputs.push({ key, min, max });
    }
    const allow = toggle('临时允许 Codex 直接生成后续同类候选（可选）');
    const body = box(
      'co-fields',
      el(
        'p',
        '仅限本批次、本版快照和下列参数范围。最多再执行 3 次，30 分钟内有效。改包、收到新审阅、关闭所有协同页或停止服务后失效。不会自动通过审批。',
      ),
    );
    for (const entry of inputs)
      body.append(el('strong', entry.key), box('co-row', entry.min.label, entry.max.label));
    body.hidden = true;
    allow.control.onchange = () => {
      body.hidden = !allow.control.checked;
    };
    children.push(box('co-card', allow.label, body));
    return () =>
      allow.control.checked
        ? Object.fromEntries(
            inputs.map(({ key, min, max }) => [
              key,
              { min: min.control.valueAsNumber, max: max.control.valueAsNumber },
            ]),
          )
        : undefined;
  }
  async function confirm(j, bounds) {
    if (current()) await sync.sync(true);
    await api('confirm', { jobId: j.id, planDigest: j.planDigest, bounds });
    displayed = null;
    close();
    switchView('jobs');
    await refresh();
    notice('已确认计划 · 正在本地验证');
  }
  async function show(jobId) {
    const j = await api('job', { jobId });
    const plan = j.plan,
      files = j.artifacts || [];
    const controls = [];
    const children = [
      box(
        'co-row co-wrap',
        el('strong', j.plan.name),
        el('span', states[j.state], 'co-state'),
        el('small', '共 ' + plan.outputs.length + ' 份 · ' + time(j.createdAt)),
      ),
    ];
    if (j.error) children.push(el('p', j.error, 'co-warn'));
    if (plan.kind === 'build') {
      const build = state().project.build;
      children.push(
        el(
          'p',
          '将调用本机预登记的构建命令。该命令可能改写绑定工程的构建产物。确认前请核对路径和参数。',
          'co-warn',
        ),
        el('pre', state().project.root + '\n' + JSON.stringify(build, null, 2)),
      );
    }
    if (j.state === 'waiting') {
      children.push(
        el('p', '只在本机新建候选，全部检查通过后再交付。此次授权仅适用于下方计划，不会代替审阅人通过审批。'),
        el('small', '目标目录　' + state().project.output + ' / ' + j.id),
      );
      const getBounds = offerGrant(plan, children);
      controls.push(
        btn(
          '确认' + (plan.kind === 'build' ? '构建工程' : '导出 ' + j.plan.outputs.length + ' 份'),
          () => confirm(j, getBounds()),
          'accent',
        ),
      );
    } else if (j.state === 'planned') {
      children.push(el('p', 'Codex 已完成预检，等待提交计划。需要执行时请让 Codex 提交。', 'co-muted'));
    } else if (j.state === 'running' || j.state === 'queued') {
      children.push(el('p', j.progress.phase || '任务正在排队'));
      controls.push(btn('刷新进度', () => show(jobId)));
    }
    if (!done(j)) controls.unshift(btn('取消任务', () => cancel(j.id)));
    if (files.length) {
      const buttonsFor = (file) => {
        const get = () => api('artifact', { jobId, fileId: file.id }, true);
        const line = box(
          'co-actions',
          btn('下载', async () => download(file.name, await get(), 'application/octet-stream')),
        );
        if (file.kind === 'html')
          line.prepend(
            btn(
              '载入复验',
              async () => {
                const fileData = new File([await get()], file.name, { type: 'text/html' });
                close();
                await load(fileData);
              },
              'accent',
            ),
          );
        return line;
      };
      for (const f of files.slice().sort((a, b) => Number(b.kind === 'zip') - Number(a.kind === 'zip'))) {
        const card = box(
          'co-card',
          box('co-row', el('strong', f.name), el('small', Math.ceil(f.bytes / 1024) + ' KB')),
        );
        card.append(el('small', 'SHA-256　' + f.sha256));
        if (f.kind === 'html') {
          const verified = f.verification === 'startup-values' ? '启动参数一致' : '启动检查已通过';
          const status = {
            pending: '待人工复验',
            approved: '已记录通过',
            conflict: '审批记录冲突，请人工核对',
            'changes-requested': '已退回',
          }[f.approval];
          card.append(
            el(
              'p',
              verified + ' · ' + status,
              f.approval === 'conflict' || f.approval === 'changes-requested' ? 'co-warn' : 'co-ok',
            ),
          );
          if (f.checks?.length) card.append(el('pre', JSON.stringify(f.checks, null, 2)));
        }
        card.append(buttonsFor(f));
        children.push(card);
      }
    }
    const details = el('details');
    details.open = !files.length;
    details.append(el('summary', '逐包差异与快照摘要'));
    for (const out of plan.outputs) {
      const card = box('co-card', el('strong', out.name));
      if (out.originalSha256)
        card.append(
          el('small', '原件 ' + short(out.originalSha256) + '　工作副本 ' + short(out.workingSha256)),
        );
      if (!out.diff.length) card.append(el('p', '保留当前值 · 重开检查'));
      for (const d of out.diff)
        card.append(el('div', d.path + '　' + shown(d.before) + ' → ' + shown(d.after), 'co-value'));
      if (out.startupRequired) card.append(el('small', '无静态清单，重开核对可写字段和实际值。'));
      details.append(card);
    }
    details.append(el('small', '计划 SHA-256　' + j.planDigest));
    children.push(details);
    displayed = jobId;
    open('候选任务', children, controls);
  }
  ui.wire($('co-plan'), start);
  ui.wire($('co-build'), build);
  ui.wire($('co-offer'), start);
  return { render, start, show };
}

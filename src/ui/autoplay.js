import { $, element, download } from './dom.js';

function describe(step) {
  if (step.label) return step.label;
  const point = (p) => (typeof p === 'string' ? p : p.map((n) => Math.round(n * 100) + '%').join(', '));
  switch (step.action) {
    case 'wait':
      return '等待 ' + step.ms / 1000 + ' 秒';
    case 'waitFor':
      return '等待 ' + point(step.target) + (step.text ? ' 显示「' + step.text + '」' : '');
    case 'key':
      return '按下 ' + step.code;
    case 'tap':
      return (step.duration >= 500 ? '按住 ' : '点击 ') + point(step.target);
    case 'drag':
      return '拖动 ' + point(step.from) + ' → ' + point(step.to);
  }
}

export function createAutoplayPanel({ start, stop, change, upload, forget, author, preview }) {
  const button = $('autoplay-button');
  const menu = $('autoplay-menu');
  const source = $('autoplay-source');
  const status = $('autoplay-status');
  const progress = $('autoplay-progress');
  const options = $('autoplay-options');
  let plan,
    direct = false,
    active = false;
  function close() {
    if (menu.matches(':popover-open')) menu.hidePopover();
  }
  menu.addEventListener('beforetoggle', (event) => {
    const open = event.newState === 'open';
    button.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const rect = button.getBoundingClientRect();
    const top = Math.max(8, Math.min(rect.bottom + 6, innerHeight - 325));
    menu.style.top = top + 'px';
    menu.style.left = Math.max(8, Math.min(rect.right - 225, innerWidth - 342)) + 'px';
    menu.style.maxHeight = innerHeight - top - 8 + 'px';
  });
  window.addEventListener('resize', close);
  button.onclick = () => {
    if (active) stop();
    else if (direct) start('play');
  };
  $('autoplay-preview').onclick = () => {
    if (plan) preview(plan);
  };
  $('autoplay-start').onclick = () => start('play');
  $('autoplay-record').onclick = () => start('record');
  $('autoplay-forget').onclick = forget;
  $('autoplay-author').onclick = () => {
    close();
    author();
  };
  source.onchange = () => change(source.value);
  const file = $('autoplay-file');
  $('autoplay-import').onclick = () => file.click();
  file.onchange = () => {
    const entry = file.files[0];
    file.value = '';
    if (entry) upload(entry);
  };
  $('autoplay-export').onclick = () => {
    if (!plan) return;
    const json = JSON.stringify({ version: 1, plans: [plan] }, null, 2);
    download(
      'playable-autoplay' + (plan.stageId ? '-' + plan.stageId : '') + '.json',
      json,
      'application/json',
    );
  };
  function show({ game, local, selected, warning, stageId }) {
    source.hidden = !game || !local;
    $('autoplay-forget').hidden = !local || selected !== 'local';
    source.value = selected;
    plan = selected === 'local' ? local : game;
    direct = !!plan && selected === 'game';
    button.toggleAttribute('data-live', direct);
    $('autoplay-start').textContent = selected === 'local' ? '从头执行录制' : '接管当前进度';
    $('autoplay-start').disabled = $('autoplay-export').disabled = $('autoplay-preview').disabled = !plan;
    $('autoplay-help').textContent =
      (direct
        ? (plan.steps[0].checkpoint
            ? '按当前阶段和最近的未完成点位接管。'
            : '按本轮脚本进度接管，未配置游戏点位。') + '直接操作可打断，再点托管可继续。'
        : '本机脚本从头重玩，导出托管预览后可随包运行。') + '按 P 暂停或继续。录制会重玩，结束时点「保存」。';
    syncButton();
    $('autoplay-origin').textContent = !plan ? '未配置' : selected === 'game' ? '随包脚本' : '本机脚本';
    $('autoplay-name').textContent =
      plan?.name || warning || (stageId ? '当前阶段' : '完整作品') + '暂无托管脚本';
    $('autoplay-goal').textContent =
      plan?.goal || '可让协同根据策划案和实际玩法编写脚本，也可以自己示范一遍或导入脚本。';
    $('autoplay-details').hidden = !plan;
    $('autoplay-details').open = false;
    $('autoplay-length').textContent = plan ? '查看 ' + plan.steps.length + ' 步操作' : '';
    $('autoplay-steps').replaceChildren(
      ...(plan?.steps || []).map((step) => element('li', '', describe(step))),
    );
  }
  function syncButton() {
    if (active || direct) button.removeAttribute('popovertarget');
    else button.setAttribute('popovertarget', menu.id);
    options.disabled = active;
    if (!active) button.title = direct ? '直接接管当前进度，无需重玩' : '查看托管步骤或录制操作';
  }
  function update(state, message = '', recording = false) {
    const toast = $('toast');
    if (state === 'starting' && toast.textContent === status.textContent) toast.hidden = true;
    active = ['starting', 'recording', 'running', 'paused', 'saving'].includes(state);
    const label = !active ? '自动托管' : recording ? '停止并保存录制' : '停止托管';
    syncButton();
    button.disabled = state === 'saving';
    button.setAttribute('aria-pressed', String(active));
    button.setAttribute('aria-label', label);
    button.querySelector('span').textContent = !active ? '托管' : recording ? '保存' : '停止';
    if (active) button.title = label;
    status.dataset.state = state;
    status.textContent = message;
    progress.hidden = !active;
    progress.textContent = message;
    progress.title = message;
  }
  function step(index) {
    const item = plan?.steps[index];
    if (!item) return '';
    const cp = item.checkpoint;
    return (cp ? cp.stage + ' · ' + cp.point : index + 1 + '/' + plan.steps.length) + ' · ' + describe(item);
  }
  return { show, update, step, close };
}

import { $ } from '../ui/dom.js';
import { showModels } from './models.js';

const phases = {
  starting: '启动中',
  running: '服务运行中',
  stopping: '正在停止',
  stopped: '服务已停止',
  error: '启动失败',
};
const fields = [
  ['project', '开发目录', '未绑定 · 使用独立练习目录'],
  ['entry', '试玩入口', '按构建配置或自动查找 dist/index.html、index.html'],
  ['profile', '构建配置', '可选 · 仅选择你信任的构建 JSON'],
  ['inbox', '审批收件', '使用当前开发目录的独立收件箱'],
  ['codex', 'Codex 程序', '自动识别桌面 Codex'],
];
export function mountDesktop({
  client,
  state,
  offline,
  confirmLeave,
  hasDraft,
  toast,
  openChat,
  projectChanged,
  projectApplied,
}) {
  const pipe = window.chrome.webview,
    dialog = $('ds-dialog');
  const post = (action) => pipe.postMessage(action);
  let phase = 'starting',
    settings = {},
    draft = {},
    address = '',
    reason = '',
    pairError = '';
  const rowViews = new Map();
  document.body.dataset.native = '';
  document
    .querySelector('.brand h1')
    ?.setAttribute('data-version', 'v' + window.reviewPackage.release.version);
  $('ds-bar').hidden = false;
  $('co-start-service').hidden = false;
  $('co-desktop-help').textContent = '启动后即可读取本机审批记录、与 Codex 对话和生成候选包。';
  function message(value) {
    const target = dialog.open ? $('ds-warning') : $('ds-banner');
    target.textContent = value;
    target.hidden = !value;
  }
  function warning() {
    return reason || pairError || state()?.chat?.error || '';
  }
  function canStop() {
    const s = state();
    const busy = s?.chat?.busy || s?.chat?.tabs?.some((tab) => tab.busy) ||
      s?.jobs?.some((j) => ['queued', 'running'].includes(j.state));
    return !busy || confirm('Codex 或候选任务正在运行。继续会中断任务，已写入的文件会保留。确认继续？');
  }
  async function confirmClose(action) {
    try {
      if (!canStop()) return false;
      if (hasDraft() && !confirm(action + '会清空未发送的对话草稿。是否继续？')) return false;
      return await confirmLeave(action);
    } catch (error) {
      message('工作区未能保存 · ' + error.message);
      return false;
    }
  }
  window.workbenchRequestClose = () => {
    confirmClose('退出工作台').then((ok) => post(ok ? 'allowClose' : 'denyClose'));
    return true;
  };
  function render() {
    const running = phase === 'running',
      disabled = ['starting', 'stopping'].includes(phase);
    $('ds-bar').dataset.status = dialog.dataset.status = phase;
    $('ds-status').textContent = phases[phase];
    $('ds-status').title = running ? address : reason;
    $('ds-power').textContent = running ? '停止服务' : '启动服务';
    $('ds-power').title = running ? '停止服务 · Ctrl+Alt+X' : '启动服务 · Ctrl+Alt+R';
    $('ds-power').setAttribute('aria-keyshortcuts', running ? 'Control+Alt+X' : 'Control+Alt+R');
    $('ds-power').disabled = disabled;
    $('ds-restart').disabled = !running;
    $('ds-settings').disabled = $('ds-root').disabled = disabled;
    $('ds-path').textContent = settings.project?.split(/[\\/]/).filter(Boolean).at(-1) || '绑定开发目录';
    $('ds-root').title = settings.project || '选择 Codex 可以协同开发的源码目录';
    $('co-start-service').textContent = disabled ? phases[phase] : running ? '重新连接' : '启动服务';
    $('co-start-service').disabled = disabled;
    $('ds-inbox').disabled = $('ds-output').disabled = !running;
    $('ds-auto').checked = !!settings.auto;
    $('ds-server').textContent = phases[phase];
    $('ds-address').textContent = address || '仅监听本机回环地址';
    $('ds-apply').textContent = running ? '应用并重启' : '保存设置';
    $('ds-edition').textContent = settings.lite ? '切换至完整版' : '切换至精简版';
    $('ds-note').textContent = running
      ? '路径更改后仅重启协同服务，保留当前工作区。'
      : '下次启动服务时使用新配置。';
    if (!running) showModels(null);
    message(warning());
  }
  function editDraft() {
    for (const [key, label, placeholder] of fields) {
      if (!rowViews.has(key)) {
        const row = document.createElement('div'),
          title = document.createElement('span'),
          code = document.createElement('code');
        const pick = document.createElement('button'),
          clear = document.createElement('button');
        row.className = 'ds-field';
        title.textContent = label;
        pick.type = clear.type = 'button';
        pick.id = 'ds-pick-' + key;
        clear.id = 'ds-clear-' + key;
        pick.textContent = '选择…';
        pick.title = '选择' + label;
        clear.textContent = '×';
        clear.title = '恢复默认' + label;
        pick.setAttribute('aria-label', pick.title);
        clear.setAttribute('aria-label', clear.title);
        pick.onclick = () => post('pick/' + key);
        clear.onclick = () => post('clear/' + key);
        row.append(title, code, pick, clear);
        $(key === 'codex' ? 'ds-cli-fields' : 'ds-project-fields').append(row);
        rowViews.set(key, { pick, code, clear });
      }
      const { pick, code, clear } = rowViews.get(key);
      code.textContent = code.title = draft[key] || placeholder;
      code.toggleAttribute('data-empty', !draft[key]);
      clear.disabled = !draft[key];
      pick.disabled = !draft.project && ['entry', 'profile'].includes(key);
    }
    $('ds-apply').disabled =
      !fields.some(([key]) => draft[key] !== settings[key]) &&
      draft.managedProfile === settings.managedProfile;
  }
  $('ds-power').onclick = () => {
    const stop = phase === 'running';
    if (!stop || canStop()) post(stop ? 'stop' : 'start');
  };
  $('ds-restart').onclick = () => {
    if (canStop()) post('restart');
  };
  $('co-start-service').onclick = () => post('start');
  $('ds-auto').onchange = () => post('toggleAuto');
  $('ds-codex').onclick = openChat;
  $('co-service').hidden = false;
  $('co-service').onclick = () => post('edit');
  $('ds-channel').onclick = () => $('ch-open').click();
  $('ds-root').onclick = $('ds-settings').onclick = () => post('edit');
  $('ds-cancel').onclick = $('ds-close').onclick = () => dialog.close();
  $('ds-inbox').onclick = () => post('open/inbox');
  $('ds-output').onclick = () => post('open/output');
  function bindProject(key) {
    if (!canStop() || (hasDraft() && !confirm('切换开发目录会清空未发送的对话，继续？'))) {
      return false;
    }
    draft = {};
    post('bindProject/' + key);
    return true;
  }
  $('ds-apply').onclick = () => {
    if (!canStop()) return;
    if (
      settings.project !== draft.project &&
      hasDraft() &&
      !confirm('切换开发目录会清空尚未发送的对话草稿和引用，是否继续？')
    )
      return;
    $('ds-apply').disabled = true;
    post('apply');
  };
  $('ds-shortcut').onclick = () => post('shortcut');
  $('ds-edition').onclick = async () => {
    if (!(await confirmClose('切换版本'))) return;
    dialog.close();
    post('edition');
  };
  pipe.addEventListener('message', (event) => {
    const packet = event.data;
    if (!packet || typeof packet !== 'object') return;
    switch (packet.type) {
      case 'status': {
        const before = phase;
        phase = packet.status;
        settings = packet.settings;
        reason = packet.message;
        if (phase !== 'running') {
          address = pairError = '';
          if (before === 'running' || phase === 'error' || phase === 'stopped') {
            client.reset();
            offline('');
          }
        }
        render();
        break;
      }
      case 'ready':
        address = packet.origin;
        pairError = '';
        render();
        client.start(packet);
        break;
      case 'draft':
        draft = packet.settings;
        editDraft();
        if (!dialog.open) {
          dialog.showModal();
          $('ds-dialog').querySelector('.ds-scroll').scrollTop = 0;
        }
        message(warning());
        break;
      case 'applied':
        if (packet.projectKey) {
          projectApplied(packet.projectKey);
          break;
        }
        if (draft.project !== settings.project) {
          projectChanged();
        }
        dialog.close();
        toast('协同设置已保存');
        break;
      case 'shortcut':
        $('ds-shortcut').textContent = packet.message;
        $('ds-shortcut').disabled = true;
        break;
      case 'folderError':
        toast(packet.message);
        break;
      case 'warning':
        editDraft();
        message(packet.message);
        break;
    }
  });
  post('hello');
  return {
    bindProject,
    control(action) {
      if (phase === 'running') $(action === 'stop' ? 'ds-power' : 'ds-restart').click();
      else if (action === 'restart') $('ds-power').click();
    },
    offline(error) {
      pairError = error;
      render();
    },
    online() {
      pairError = '';
      render();
    },
    chat() {
      message(warning());
    },
  };
}

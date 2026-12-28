import { $ } from '../ui/dom.js';
import { el, box, field } from './elements.js';
import { filePage, hashText, serviceOrigin } from './client.js';

const localOptions = {
  cache: 'no-store',
  credentials: 'omit',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
};

// Discovery alone never authorizes access or supplies a destination URL.
async function detectService() {
  try {
    const response = await fetch(serviceOrigin + '/launcher/status', {
      ...localOptions,
      signal: AbortSignal.timeout(1600),
    });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json'))
      return 'occupied';
    const marker = await response.json();
    if (marker?.service !== 'playable-workbench' || marker.protocol !== 1) return 'occupied';
    return marker.inline === true ? 'running' : 'legacy';
  } catch {
    return 'offline';
  }
}

async function claim(verifier) {
  const response = await fetch(serviceOrigin + '/api/pair', {
    ...localOptions,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ verifier }),
    signal: AbortSignal.timeout(3000),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw Error('协同服务拒绝了连接，请检查本机版本。');
  const session = await response.json();
  if (session?.launcher !== true || !/^[\w-]{43}$/.test(session.token)) throw Error('协同服务响应无效。');
  return session.token;
}

export function mountBrowser({ client, ui, openChat, connectFile, toast }) {
  if (!filePage) return null;
  const cards = [...document.querySelectorAll('.co-local')];
  let phase = 'checking', attempt = 0, lastCheck = 0, timer;
  $('co-native-instructions').hidden = true;
  $('co-offline-note').textContent = '在此页连接，保留当前工程、试玩进度和编辑内容。';
  const status = {
    checking: '正在检测本机服务',
    offline: '未检测到本机服务',
    starting: '等待本机授权',
    stopping: '正在关闭旧服务',
    restarting: '正在刷新服务',
    running: '本机服务已启动',
    paired: '已连接',
    legacy: '检测到旧版服务',
    occupied: '本机端口已占用',
  };
  const waiting = () => ['starting', 'stopping', 'restarting'].includes(phase);
  const canManage = () => ['running', 'paired', 'legacy'].includes(phase);
  function serviceButton(action) {
    const stop = action === 'stop';
    const shortcut = stop ? 'Ctrl+Alt+X' : 'Ctrl+Alt+R';
    const button = ui.btn(stop ? '关闭旧服务' : '刷新服务', () => control(action), 'co-local-' + action);
    button.title = (stop ? '关闭本机协同服务' : '重启并在本页重新连接') + ' · ' + shortcut;
    button.setAttribute('aria-keyshortcuts', shortcut.replace('Ctrl', 'Control'));
    return button;
  }
  function render(next, hint = '') {
    phase = next;
    const busy = waiting() || next === 'checking';
    const paired = next === 'paired';
    if (next === 'legacy' && !hint) hint = '任务结束后点「刷新服务」，用新版协同包重启并连接当前页面。';
    if (next === 'occupied') hint = '端口 43127 正由其他程序使用，请释放端口后重新检测。';
    if (!paired && !client.online) $('co-connection').textContent = next === 'running' ? '待连接' : '离线';
    for (const card of cards) {
      card.hidden = false;
      card.dataset.phase = next;
      const local = (name) => card.querySelector('.co-local-' + name);
      local('state').textContent = status[next];
      local('check').disabled = busy;
      local('check').hidden = paired;
      local('help').textContent = paired ? '服务说明' : '首次设置';
      local('stop').hidden = local('restart').hidden = !canManage();
      const button = local('open');
      button.disabled = next === 'checking';
      button.textContent = paired ? '进入对话' : next === 'running' ? '连接协同' :
        waiting() ? '取消等待' : next === 'legacy' || next === 'occupied' ? '重新检测' : '一键启动';
      button.title = paired ? '打开 Codex 面板' : waiting() ? '停止等待本机启动器' : '在当前页面连接本机服务';
      local('hint').textContent = hint;
      local('hint').hidden = !hint;
    }
  }
  function help() {
    if (waiting()) cancel();
    const allowManual = !client.online && phase !== 'paired';
    const step = (name, text) => box('co-card', el('strong', name), el('p', text));
    const code = field('一次性连接码');
    code.control.type = 'password';
    code.control.autocomplete = 'off';
    code.control.spellcheck = false;
    code.control.placeholder = '粘贴服务窗口中的连接码';
    const manual = ui.btn('用连接码连接', async () => {
      const value = code.control.value.trim();
      if (!/^[a-f0-9]{64}$/.test(value)) throw Error('请粘贴服务窗口显示的完整连接码。');
      if ((await detectService()) !== 'running') throw Error('请先启动新版协同服务。');
      const id = ++attempt;
      clearTimeout(timer);
      const token = await claim(value);
      if (id !== attempt) return;
      code.control.value = '';
      if (!token) throw Error('连接码已失效，请重新运行启动脚本获取新码。');
      ui.close();
      attach(token);
    }, 'accent');
    const service = step('本机服务 · 43127', 'Ctrl+Alt+X 关闭旧服务，Ctrl+Alt+R 重启服务并在本页重连。操作会断开其他工程，请先保存草稿、等待任务完成。');
    if (canManage()) service.append(box('co-actions', serviceButton('stop'), serviceButton('restart')));
    ui.open('本机协同服务', [
      service,
      step('首次启用 · Windows', '完整解压 HTML 协同包，双击「启用一键启动.cmd」。只为当前用户注册，可用「移除一键启动.cmd」撤销。'),
      step('找不到原服务窗口', '可在新版协同包里双击「关闭旧服务.cmd」或「刷新服务.cmd」。只在自己发起操作后确认 Windows 提示。'),
      ...(allowManual ? [
        step('无法唤起启动器', '双击「启动协同服务.cmd」，在下方粘贴服务窗口中的一次性连接码。请勿转发。'),
        code.label,
      ] : []),
    ], [ui.btn('关闭', ui.close), ...(allowManual ? [manual] : [])]);
  }
  async function detect(manual = false) {
    if (client.online || waiting() || (phase === 'paired' && client.launcher)) return;
    if (manual) render('checking');
    lastCheck = Date.now();
    const id = ++attempt;
    const state = await detectService();
    if (id === attempt && !client.online) render(state);
  }
  function attach(token) {
    ++attempt;
    clearTimeout(timer);
    render('paired');
    connectFile(token);
  }
  function cancel() {
    ++attempt;
    clearTimeout(timer);
    if (client.online || (client.launcher && !client.paired)) {
      render('paired');
      return client.checkFile();
    }
    render('checking');
    return detect();
  }
  function launch() {
    if (waiting()) return cancel();
    if (client.online || (phase === 'paired' && client.launcher)) return openChat();
    if (phase === 'checking') return;
    if (phase === 'legacy' || phase === 'occupied') return detect(true);
    return requestLauncher('connect');
  }
  function control(action) {
    if (waiting()) return toast('正在等待启动器，请在 Windows 窗口确认操作');
    if (!canManage() && !(phase === 'offline' && action === 'restart')) return toast(status[phase]);
    if (ui.dialog.open) ui.close();
    return requestLauncher(action);
  }
  async function requestLauncher(action) {
    const id = ++attempt;
    const initial = phase;
    const stop = action === 'stop', restart = action === 'restart';
    const script = stop ? '关闭旧服务.cmd' : '刷新服务.cmd';
    if (stop || restart) {
      const hint = '请在 Windows 确认。未弹出窗口时可双击「' + script + '」。';
      render(stop ? 'stopping' : 'restarting', hint);
      toast(hint);
    } else render('starting', '请允许打开本机启动器。未启用时可点「首次设置」使用连接码。');
    let verifier;
    // Only the digest leaves via the registered handler. Neither project paths
    // nor session credentials appear in a navigation, history or command line.
    try {
      let value = 'service';
      if (!stop) {
        verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)),
          (n) => n.toString(16).padStart(2, '0')).join('');
        value = await hashText(verifier);
      }
      if (id !== attempt) return;
      location.assign('playable-workbench://' + action + '/' + value);
    } catch {
      const hint = stop || restart ? '无法启动，请双击「' + script + '」。' : '无法启动，请点「首次设置」查看连接方式。';
      toast(hint);
      return render(initial, hint);
    }
    const deadline = Date.now() + 30000;
    let missed = 0;
    async function check() {
      if (id !== attempt) return;
      const state = await detectService();
      if (id !== attempt) return;
      if (state === 'occupied' || (state === 'legacy' && !restart && !stop)) return render(state);
      missed = state === 'offline' ? missed + 1 : 0;
      if (stop && missed >= 2) {
        client.detachFile();
        render('offline');
        return toast('本机协同服务已关闭');
      }
      if (!stop && state === 'running') {
        try {
          const token = await claim(verifier);
          if (id !== attempt) return;
          if (token) {
            attach(token);
            if (restart) toast('服务已刷新，已在本页重新连接');
            return;
          }
        } catch {
          // A service starting or stopping can briefly refuse connections.
        }
      }
      if (Date.now() >= deadline) {
        if (!stop && !restart) return render(state, '尚未连接。请允许打开本机启动器，或在「首次设置」中使用连接码。');
        const hint = '未确认操作完成。请检查启动器，或双击「' + script + '」。';
        toast(hint);
        if (state === 'offline') client.detachFile();
        if (client.online || (client.launcher && !client.paired)) {
          render('paired', hint);
          return client.checkFile();
        }
        return render(state, hint);
      }
      timer = setTimeout(check, 700);
    }
    timer = setTimeout(check, 450);
  }
  $('co-service').hidden = false;
  $('co-service').onclick = help;
  for (const card of cards) {
    card.querySelector('.co-local-open').before(serviceButton('stop'), serviceButton('restart'));
    card.querySelector('.co-local-open').onclick = launch;
    card.querySelector('.co-local-help').onclick = help;
    card.querySelector('.co-local-check').onclick = () => detect(true);
  }
  function revisit() {
    if (phase === 'paired' && !client.online && client.launcher) return client.checkFile();
    if (Date.now() - lastCheck > 2500) detect();
  }
  window.addEventListener('focus', revisit);
  window.addEventListener('pageshow', revisit);
  render('checking');
  detect();
  return {
    revisit,
    control,
    online() {
      if (waiting()) return;
      ++attempt;
      clearTimeout(timer);
      render('paired');
    },
    offline() {
      if (phase === 'paired') render('checking');
      detect();
    },
  };
}

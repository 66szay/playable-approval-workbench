import { createForwardClient } from './client.js';

const config = '.web-game-pack.local.json';
const legacy = '.osupload.local.json';
const oldMode = '.osupload-mode';
const names = [config, legacy, oldMode];

// The only persistent copy of login details is the explicitly chosen project's
// local file. Never include this object in package bindings, exports or IndexedDB.
function validate(value) {
  if (value?.mode === 'anonymous') return { mode: 'anonymous' };
  if (value?.mode !== 'login') throw Error('请选择登录或匿名提交。');
  const { username, password } = value;
  createForwardClient(value);
  return { mode: 'login', username, password };
}

async function read(root, name) {
  try {
    const file = await (await root.getFileHandle(name)).getFile();
    return await file.text();
  } catch (error) {
    if (error.name === 'NotFoundError') return null;
    throw Error('无法读取 ' + name + '，请检查项目目录权限。');
  }
}

async function write(root, name, value, previous) {
  const handle = await root.getFileHandle(name, { create: true });
  const writer = await handle.createWritable({ mode: 'exclusive' });
  try {
    if ((await (await handle.getFile()).text()) !== (previous ?? ''))
      throw Error('项目设置已被修改，请重新选择目录。');
    await writer.write(value);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

async function ignoreSettings(root) {
  // Some file pickers hide .git. An existing .gitignore is also a useful signal.
  const prior = await read(root, '.gitignore');
  if (prior === null) {
    let git = false;
    for await (const name of root.keys())
      if (name === '.git') {
        git = true;
        break;
      }
    if (!git) return;
  }
  const text = prior || '';
  const lines = text.split(/\r?\n/);
  const missing = names.filter((name) => !lines.includes(name) && !lines.includes('/' + name));
  if (!missing.length) return;
  const lf = text.includes('\r\n') ? '\r\n' : '\n';
  await write(
    root,
    '.gitignore',
    text + (text && !text.endsWith('\n') ? lf : '') + missing.join(lf) + lf,
    prior,
  );
}

export async function saveSettings(root, auth, previous = null) {
  const value = validate(auth);
  await ignoreSettings(root);
  const raw = JSON.stringify(value) + '\n';
  await write(root, config, raw, previous);
  if ((await read(root, config)) !== raw) throw Error('保存项目设置失败，请检查文件。');
  return { value, raw };
}

export async function loadSettings(root) {
  for (const name of names) {
    const raw = await read(root, name);
    if (raw === null) continue;
    let value;
    try {
      const parsed = name === oldMode ? { mode: raw.trim() } : JSON.parse(raw);
      if (name === oldMode && parsed.mode === 'login') return { value: parsed, raw: null, incomplete: true };
      value = validate(parsed);
    } catch {
      throw Error(name + ' 格式或账号无效，请检查项目配置。');
    }
    if (name === config) {
      await ignoreSettings(root);
      return { value, raw };
    }
    const saved = await saveSettings(root, value);
    if ((await read(root, name)) === raw) await root.removeEntry(name);
    return saved;
  }
  return null;
}

export function mountAccount(onRoot) {
  const $ = (name) => document.getElementById('ch-' + name);
  const auth = $('auth'),
    user = $('username'),
    password = $('password');
  let folder,
    saved,
    reading = false,
    revision = 0;
  const status = (text, error = false) => {
    $('setting').textContent = text;
    $('setting').dataset.error = String(error);
  };
  function clear() {
    user.value = password.value = '';
  }
  function render() {
    const login = auth.value === 'login';
    const stored = login && saved?.value?.mode === 'login' && !saved.incomplete;
    $('credentials').hidden = !login;
    if (!login) clear();
    user.placeholder = stored ? '已读取项目账号' : '零上账号';
    password.placeholder = stored ? '留空沿用原账号密码' : '密码';
    $('save-auth').hidden = !folder || !auth.value || reading;
    $('save-auth').textContent = login ? '明文保存账号到项目' : '保存匿名设置并清除项目账号';
    if (reading) status('正在读取项目设置…');
    else if (folder)
      status(
        '项目「' +
          folder.name +
          '」' +
          (stored ? ' · 已有登录设置' : '') +
          '。仅点击保存才会更新 .web-game-pack.local.json。',
      );
    else status('仅本次使用。可选择项目目录，读取或保存该项目的提交方式。');
  }
  function credentials() {
    if (reading) throw Error('请等待读取项目设置。');
    if (auth.value === 'login' && !user.value && !password.value && saved?.value.mode === 'login')
      return validate(saved.value);
    return validate({ mode: auth.value, username: user.value, password: password.value });
  }
  async function select(root) {
    const id = ++revision;
    folder = root || null;
    saved = null;
    clear();
    auth.value = '';
    reading = !!root;
    onRoot(folder);
    render();
    if (!root) return;
    try {
      const info = await loadSettings(root);
      if (id !== revision) return;
      saved = info;
      auth.value = info?.value.mode || '';
      reading = false;
      render();
    } catch (error) {
      if (id !== revision) return;
      reading = false;
      render();
      status(error.message, true);
    }
  }
  $('root').hidden = !window.showDirectoryPicker;
  $('root').onclick = async () => {
    try {
      await select(await window.showDirectoryPicker({ mode: 'readwrite', id: 'review-pack-project' }));
    } catch (e) {
      if (e.name !== 'AbortError') status('无法打开项目目录，请重新选择。', true);
    }
  };
  auth.onchange = render;
  $('save-auth').onclick = async () => {
    const id = revision,
      target = folder;
    try {
      const settings = credentials();
      $('save-auth').disabled = true;
      const info = await saveSettings(target, settings, saved?.raw);
      if (id !== revision) return;
      if (saved?.incomplete && (await read(target, oldMode))?.trim() === 'login')
        await target.removeEntry(oldMode);
      if (id !== revision) return;
      saved = info;
      clear();
      auth.value = info.value.mode;
      render();
      status('已保存到「' + folder.name + '」的 ' + config + '，未提交任务。');
    } catch (e) {
      if (id === revision) status(e.message, true);
    } finally {
      $('save-auth').disabled = false;
    }
  };
  return { select, credentials };
}

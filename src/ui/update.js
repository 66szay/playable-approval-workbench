// Only the workbench host reads release metadata. Imported playable documents live in separate frames.
(() => {
  'use strict';
  const release = window.reviewPackage.release;
  const stableVersion = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
  if (
    !release ||
    !stableVersion.test(release.version) ||
    !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(release.repository)
  )
    return;
  const installed = release.version;
  const repository = release.repository;
  const source = 'https://raw.githubusercontent.com/' + repository + '/';
  const manifestPath = '/distribution/release.json';
  const edition = window.reviewPackage.edition || 'full';
  if (edition !== 'lite' && edition !== 'full') return;
  const lite = edition === 'lite';
  const filename = lite ? 'playable-workbench-lite.html' : 'playable-workbench.html';
  const localFilename =
    location.protocol === 'file:' ? decodeURIComponent(location.pathname.split('/').pop()) : '';
  const canReplace =
    localFilename && !document.getElementById('kb-seed') &&
    window.isSecureContext && typeof window.showOpenFilePicker === 'function';

  const button = document.createElement('button');
  button.id = 'update-button';
  button.type = 'button';
  const label = document.createElement('span');
  button.title = label.textContent = '版本更新';
  button.append(label);
  button.setAttribute('aria-haspopup', 'dialog');
  document.querySelector('.header-actions').append(button);
  const dialog = document.createElement('dialog');
  dialog.id = 'workbench-update-dialog';
  dialog.setAttribute('aria-labelledby', 'update-title');
  dialog.innerHTML = [
    '<header><h2 id="update-title">工作台版本更新</h2><button type="button" id="update-close">关闭</button></header>',
    '<p class="update-meta">本地' +
      (lite ? '精简版' : '完整版') +
      ' <strong id="update-current"></strong> · <a target="_blank" rel="noopener noreferrer">GitHub 发布页</a></p>',
    '<p class="update-meta">更新来源为 ' + repository + '。下载的是该仓库的发行版，请保留本地独立工程。</p><p id="update-status" role="status"></p>',
    '<p class="update-hint" hidden>打开新版或刷新前，请先导出要保留的' +
      (lite ? '' : '审阅记录和') +
      '试玩修改。</p>',
    '<div class="update-actions"><button type="button" id="update-check">检查更新</button>',
    '<button type="button" id="update-download" class="accent" hidden>下载新版 HTML</button>',
    '<button type="button" id="update-replace" hidden>替换本地工作台</button></div>',
  ].join('');
  document.body.append(dialog);
  dialog.querySelector('a').href = 'https://github.com/' + repository + '/releases';
  dialog.querySelector('#update-current').textContent = 'v' + installed;
  const status = dialog.querySelector('#update-status');
  const check = dialog.querySelector('#update-check');
  const download = dialog.querySelector('#update-download');
  const replace = dialog.querySelector('#update-replace');
  let latest = null;
  let busy = false;
  let replaced = false;

  function paint() {
    const available = Boolean(latest);
    button.toggleAttribute('data-available', available);
    label.textContent = replaced ? '工作台已更新' : available ? '更新至 v' + latest.version : '版本更新';
    button.title = label.textContent;
    check.disabled = busy || replaced;
    download.hidden = !available;
    replace.hidden = !available || !canReplace;
    download.disabled = replace.disabled = busy;
    dialog.querySelector('.update-hint').hidden = !available && !replaced;
  }
  function newer(candidate) {
    const local = installed.split('.').map(Number);
    const remote = candidate.split('.').map(Number);
    for (let i = 0; i < local.length; i++) {
      if (remote[i] !== local[i]) return remote[i] > local[i];
    }
    return false;
  }
  async function fetchRelease(ref, file, binary) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(source + ref + file, {
        signal: controller.signal,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('GitHub 返回 HTTP ' + response.status);
      return binary ? await response.arrayBuffer() : await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw new Error('连接 GitHub 超时，请稍后重试。');
      if (error instanceof TypeError) throw new Error('无法连接 GitHub，请检查网络后重试。');
      if (error instanceof SyntaxError) throw new Error('GitHub 发行清单格式异常。');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
  const validDigest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  async function readManifest(ref) {
    const manifest = await fetchRelease(ref, manifestPath, false);
    if (
      !manifest ||
      typeof manifest.version !== 'string' ||
      !stableVersion.test(manifest.version) ||
      !validDigest(manifest.sha256)
    ) {
      throw new Error('GitHub 发行清单缺少有效的版本号或 SHA-256。');
    }
    // A pre-Lite release can still be compared, but its full hash must never
    // authorize a Lite download or replacement.
    if (lite && !validDigest(manifest.liteSha256)) {
      if (manifest.version !== installed && !newer(manifest.version)) return { version: manifest.version };
      throw new Error('GitHub 发行清单缺少精简版 SHA-256，请稍后再检查更新。');
    }
    return { version: manifest.version, sha256: lite ? manifest.liteSha256 : manifest.sha256 };
  }
  async function sha256(bytes) {
    if (!globalThis.crypto?.subtle) throw new Error('浏览器缺少 SHA-256 校验功能，可使用发布页下载。');
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
  }
  async function verifiedFile() {
    status.textContent = '正在下载并校验 v' + latest.version + '…';
    const bytes = await fetchRelease('v' + latest.version, '/distribution/' + filename, true);
    if ((await sha256(bytes)) !== latest.sha256)
      throw new Error('下载文件的 SHA-256 校验失败。请重新检查更新。');
    const header = new TextDecoder().decode(bytes.slice(0, 4096));
    if (!header.includes('<meta name="playable-review-version" content="' + latest.version + '">')) {
      throw new Error('下载文件的工作台版本标记与发行清单不符。');
    }
    if (!header.includes('<meta name="playable-review-edition" content="' + edition + '">')) {
      throw new Error('下载文件与当前工作台类型不符，已停止更新。');
    }
    return bytes;
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    paint();
    try {
      await action();
    } catch (error) {
      if (error.name === 'AbortError') status.textContent = '已取消。';
      else if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
        status.textContent = '浏览器未授权本地文件写入。可以使用“下载新版 HTML”。';
      } else status.textContent = error.message || '更新失败，请重试。';
    } finally {
      busy = false;
      paint();
    }
  }
  async function checkUpdates() {
    latest = null;
    paint();
    status.textContent = '正在检查 GitHub 版本…';
    const manifest = await readManifest('main');
    if (newer(manifest.version)) {
      latest = manifest;
      status.textContent = 'GitHub 已发布 v' + latest.version + '，可下载经过校验的工作台。';
    } else {
      status.textContent =
        manifest.version === installed ? '当前已是最新版本。' : '本地版本高于 GitHub 发布版本。';
    }
  }
  async function downloadUpdate() {
    const bytes = await verifiedFile();
    const url = URL.createObjectURL(new Blob([bytes], { type: 'text/html;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    status.textContent = '已校验并发起下载。请从下载目录打开新版 HTML，或手动替换旧文件。';
  }
  async function replaceUpdate() {
    status.textContent = '请选择当前打开的工作台文件 ' + localFilename + '。';
    const [handle] = await window.showOpenFilePicker({
      types: [{ description: '工作台 HTML', accept: { 'text/html': ['.html', '.htm'] } }],
      multiple: false,
    });
    if (handle.name !== localFilename)
      throw new Error('文件名与当前工作台不同，请选择 ' + localFilename + '。');
    if ((await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') {
      throw new Error('未获得写入权限。可以使用“下载新版 HTML”。');
    }
    // Read the tagged manifest for the version that is running, to protect user-edited or unrelated files.
    const original = await readManifest('v' + installed);
    if (original.version !== installed) throw new Error('无法核对本地工作台的原始发行版本。');
    const bytes = await verifiedFile();
    const writer = await handle.createWritable({ mode: 'exclusive' });
    try {
      const file = await handle.getFile();
      if ((await sha256(await file.arrayBuffer())) !== original.sha256) {
        throw new Error('所选文件与当前版本原件不同，已停止替换。可下载新版到其他位置。');
      }
      await writer.write(bytes);
      await writer.close();
    } catch (error) {
      try {
        await writer.abort();
      } catch {
        /* Already closed or rolled back by the browser. */
      }
      throw error;
    }
    replaced = true;
    latest = null;
    status.textContent = '新版已写入所选工作台文件。导出需要保留的内容后，刷新页面即可使用。';
  }
  button.addEventListener('click', () => dialog.showModal());
  dialog.querySelector('#update-close').addEventListener('click', () => dialog.close());
  check.addEventListener('click', () => run(checkUpdates));
  download.addEventListener('click', () => run(downloadUpdate));
  replace.addEventListener('click', () => run(replaceUpdate));
  if (release.checkOnStart) run(checkUpdates);
})();

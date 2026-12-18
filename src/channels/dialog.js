import { getExportFolder, pickExportFolder } from '../storage/exports.js';
import { readKey, writeKey } from '../storage/database.js';
import { element } from '../ui/dom.js';
import { engineOf, freezeInputs, packageNames, sourceKey } from './plan.js';
import { scanPresets, loadPreset, channelLabel } from './presets.js';
import { checkConnection } from './client.js';
import { mountTasks } from './tasks.js';

const $ = (name) => document.getElementById('ch-' + name);
const set = (name, value) => ($(name).textContent = value);
const mode = () => $('mode').value;
const independent = () => ['unity', 'cocos'].includes(mode());

function message(text, error = false) {
  set('message', text);
  $('message').dataset.error = String(error);
}
function warnStorage() {
  $('local-warning').hidden = false;
  set('local-warning', '浏览器本机存储不可用，关闭页面前请保存任务编号。');
}
function describePreset(preset, count) {
  const cfg = preset?.config;
  const channels = cfg?.selectedChannels || [];
  set('count', count + ' 个任务 · ' + channels.length + ' 个渠道');
  $('channels').replaceChildren(...channels.map((id) => element('span', '', channelLabel(id))));
  $('links').hidden = !cfg;
  $('links').querySelector('div').textContent = '';
  if (!cfg) {
    set('options', '从网页预设目录选择当前引擎的项目预设，渠道和商店配置会在这里显示。');
    return;
  }
  const groups = cfg.storeLinks.groups;
  const parts = [
    cfg.orientation === 'landscape' ? '横屏' : '竖屏',
    cfg.compressionFormat,
    cfg.compressImages ? '图片压缩 ' + cfg.compressQuality + '%' : '',
    groups.length + ' 组商店配置',
    cfg.enableCustomJs ? '含自定义 JS' : '',
  ];
  set('options', parts.filter(Boolean).join(' · '));
  const { assets } = preset;
  const lines = groups.map((group, i) =>
    [
      group.language || '默认组',
      'Android  ' + (group.androidLink || '—'),
      'iOS  ' + (group.iosLink || '—'),
      'Logo  ' + (assets.storeLinkLogos[i]?.name || '—'),
    ].join('\n'),
  );
  for (const file of [
    assets.loadingImage,
    assets.kwaiLoadingImage,
    cfg.enableCustomJs && assets.customJsFile,
  ])
    if (file) lines.push('附件  ' + file.name);
  $('links').querySelector('div').textContent = lines.join('\n\n');
}

// A binding follows the actual imported source bytes, never a generic filename.
// Only the host creates the dialog and handles the key, directory and network.
export function mountChannels({ source, capture }) {
  let items = [],
    preset = null,
    files = null,
    key = '',
    binding = null,
    scanId = 0,
    loadId = 0,
    sourceId = 0;
  let folders = {},
    locked = false,
    reading = false,
    scanning = false,
    lastRevision = -1;
  const supported = typeof window.showDirectoryPicker === 'function';
  const tasks = mountTasks({
    prepare,
    destination,
    message,
    warnStorage,
    lock(value) {
      locked = value;
      $('form').disabled = value;
      if (!value && lastRevision !== source().revision) {
        $('mode').value = 'html';
        configure().catch(report);
      }
      render();
    },
  });
  function report(e) {
    if (e.name !== 'AbortError') message(e.message, true);
  }
  function list() {
    if (independent()) {
      const file = $('file').files[0];
      return file ? [{ name: file.name, file }] : [];
    }
    const { entries, active } = source();
    if (!active) return [];
    return mode() === 'batch' ? entries : [active];
  }
  const fallback = () => (independent() ? list()[0]?.name : source().name || source().active?.name);
  const planned = () => packageNames(list(), $('name').value, fallback());
  const selected = () => items.find((i) => i.id === $('preset').value && i.engine === engineOf(mode()));
  function render() {
    const many = mode() === 'batch';
    const names = list().map((it) => it.name);
    const dest = $('dest').value;
    const folder = folders[dest];
    const needsFolder = dest === 'channel' && !folder;
    $('file').hidden = !independent();
    $('pick').hidden = dest === 'browser' || !supported;
    $('pick').textContent = folder ? '更换目录' : '选目录';
    $('name').placeholder = fallback()?.replace(/\.(?:html?|zip)$/i, '') || '默认使用源文件名';
    set(
      'source',
      independent()
        ? mode() === 'cocos'
          ? '上传所选原始 ZIP，不继承当前 HTML 的调节。'
          : '使用单独选择的 Luna 单文件 HTML。'
        : !names.length
          ? '请先在工作台导入试玩。'
          : names.join('、'),
    );
    set(
      'template',
      many
        ? '可用 {源名}、{包名}、{序号}。多份同名自动追加 -01、-02。'
        : '留空沿用导出名称，切换预设保留本次命名。',
    );
    set(
      'target',
      needsFolder
        ? '请先选择独立渠道目录。'
        : folder
          ? '将按包名在「' + folder.name + '」下建子目录。'
          : dest === 'package'
            ? '未设置包体目录，将通过浏览器下载 ZIP。'
            : '每个任务交给浏览器下载一个 ZIP。',
    );
    describePreset(preset, names.length);
    let error = '';
    try {
      const outputs = planned();
      set(
        'preview',
        outputs
          .map((name) =>
            folder
              ? folder.name + ' / ' + name + ' /'
              : needsFolder
                ? '待选目录 / ' + name + ' /'
                : name.replace(/\.zip$/i, '') + '.zip',
          )
          .join('\n') || '选择源文件后显示保存位置',
      );
    } catch (e) {
      error = e.message;
      set('preview', error);
    }
    $('preview').dataset.error = String(!!error);
    $('submit').disabled = !!(
      locked ||
      scanning ||
      reading ||
      !preset ||
      !key ||
      !names.length ||
      error ||
      needsFolder
    );
    $('preset').disabled = scanning || $('preset').options.length <= 1;
    $('save').disabled = !!(locked || scanning || reading || !preset || !key || error);
  }
  async function choose() {
    const rev = ++loadId,
      item = selected();
    preset = null;
    render();
    if (!item) return;
    try {
      const loaded = await loadPreset(item);
      if (rev !== loadId) return;
      preset = loaded;
      if (binding?.id === preset.id && binding.digest !== preset.digest)
        message('所选预设内容已更新，请核对渠道和商店配置后再出包。', true);
      else message('已读取「' + preset.name + '」。提交前请核对来源和保存位置。');
    } catch (e) {
      if (rev === loadId) report(e);
    }
    if (rev === loadId) render();
  }
  function options(id = '') {
    const subset = items.filter((it) => it.engine === engineOf(mode()));
    const choices = subset.map(
      (it) =>
        new Option(
          it.name + (subset.some((o) => o.id !== it.id && o.name === it.name) ? ' · ' + it.id : ''),
          it.id,
        ),
    );
    const placeholder = choices.length
      ? '选择项目预设'
      : items.length
        ? '没有匹配当前引擎的预设'
        : '请选择预设文件夹';
    $('preset').replaceChildren(new Option(placeholder, ''), ...choices);
    if (subset.some((it) => it.id === id)) $('preset').value = id;
    return choose();
  }
  async function configure({ restore = true, keep = false } = {}) {
    const rev = ++sourceId;
    lastRevision = source().revision;
    const entries = list(),
      old = keep ? $('preset').value : '';
    reading = true;
    key = '';
    binding = null;
    if (!keep) $('name').value = '';
    render();
    try {
      const newKey = await sourceKey(mode(), entries);
      if (rev !== sourceId) return;
      const saved = newKey ? await readKey('settings', newKey).catch(warnStorage) : null;
      if (rev !== sourceId) return;
      key = newKey;
      binding = saved;
      if (restore && saved) {
        $('name').value = saved.template || '';
        if (['package', 'channel', 'browser'].includes(saved.dest)) $('dest').value = saved.dest;
      }
      if (restore && !saved) $('dest').value = 'package';
      await options(old || saved?.id);
    } finally {
      if (rev === sourceId) {
        reading = false;
        render();
      }
    }
  }
  async function scan(keepId = true) {
    const rev = ++scanId;
    const id = keepId ? $('preset').value || binding?.id : '';
    scanning = true;
    ++loadId;
    items = [];
    preset = null;
    $('errors').hidden = true;
    set('library', '正在读取本地预设…');
    render();
    try {
      const root = files || (await getExportFolder('presets'));
      const data = root ? await scanPresets(root) : { items: [], errors: [] };
      if (rev !== scanId) return;
      items = data.items;
      const folder = files ? files[0]?.webkitRelativePath?.split('/')[0] : root?.name;
      set(
        'library',
        root
          ? (folder || '预设库') + ' · ' + items.length + ' 个预设' + (files ? ' · 本次临时使用' : '')
          : '可沿用渠道打包网页的本地预设文件夹。',
      );
      $('errors').hidden = !data.errors.length;
      $('errors').querySelector('p').textContent = data.errors.join('\n');
      if (data.errors.length && !items.length) message(data.errors[0], true);
      await options(id);
    } finally {
      if (rev === scanId) {
        scanning = false;
        render();
      }
    }
  }
  async function loadFolders() {
    const [channel, pack] = await Promise.all(['channel', 'package'].map(getExportFolder));
    folders = { channel, package: pack };
    render();
  }
  async function destination() {
    const kind = $('dest').value;
    if (kind === 'browser') return null;
    const dir = folders[kind];
    if (!dir && kind === 'channel') throw Error('请先选择独立渠道包目录。');
    if (
      dir &&
      (await dir.queryPermission({ mode: 'readwrite' })) !== 'granted' &&
      (await dir.requestPermission({ mode: 'readwrite' })) !== 'granted'
    )
      throw Error('未获得写入权限，请重新选择下载目录。');
    return dir || null;
  }
  async function saveBinding() {
    if (!key || !preset) return;
    binding = { id: preset.id, digest: preset.digest, dest: $('dest').value, template: $('name').value };
    try {
      await writeKey('settings', key, binding);
      return true;
    } catch {
      warnStorage();
      return false;
    }
  }
  async function prepare(signal) {
    const selection = selected(),
      expected = preset,
      originalKey = key,
      current = mode();
    if (!selection || !expected || reading || scanning || !key) throw Error('请等待源件和预设校验完成。');
    const dir = await destination();
    const names = planned(),
      sourceList = list();
    const fresh = await loadPreset(selection);
    if (fresh.digest !== expected.digest) {
      preset = fresh;
      throw Error('预设或附件已改变，已更新预览。请核对后再提交。');
    }
    const sources = independent() ? sourceList : await capture(current === 'batch', message);
    if (
      sourceList.length !== sources.length ||
      sources.some((it, i) => it.name !== sourceList[i].name) ||
      originalKey !== (await sourceKey(current, list())) ||
      originalKey !== key ||
      selected() !== selection
    )
      throw Error('打包来源发生变化，请重新打开出包面板。');
    const inputs = await freezeInputs(sources, names, fresh.engine, signal);
    return { inputs, preset: fresh, dir, saveBinding };
  }
  $('open').onclick = async () => {
    $('dialog').showModal();
    if (locked) return;
    try {
      message('请核对打包来源，预设和目录在本机读取。');
      const changed = lastRevision !== source().revision;
      if (changed) {
        $('mode').value = 'html';
        $('file').value = '';
      }
      await Promise.all([
        tasks.refresh(),
        loadFolders(),
        configure({ restore: changed || !key, keep: !changed }),
      ]);
      await scan();
    } catch (e) {
      report(e);
    }
  };
  $('close').onclick = () => $('dialog').close();
  $('mode').onchange = () => {
    $('file').value = '';
    $('file').accept = mode() === 'cocos' ? '.zip' : '.html,.htm';
    message('选择与来源匹配的预设。');
    configure().catch(report);
  };
  $('file').onchange = () => configure().catch(report);
  $('folder').onclick = () => {
    if (supported) pickExportFolder('presets').catch(report);
    else $('files').click();
  };
  $('files').onchange = () => {
    if (!$('files').files.length) return;
    files = Array.from($('files').files);
    $('files').value = '';
    scan(false).catch(report);
  };
  $('pick').onclick = () => pickExportFolder($('dest').value).catch(report);
  window.addEventListener('workbench-folders-changed', ({ detail: { kind } }) => {
    if (kind === 'presets') {
      files = null;
      if ($('dialog').open && !locked) scan(false).catch(report);
    } else if ($('dialog').open && !locked) loadFolders().catch(report);
  });
  $('name').oninput = render;
  $('dest').onchange = render;
  $('preset').onchange = () => choose().catch(report);
  $('refresh').onclick = () => (files ? $('files').click() : scan().catch(report));
  $('save').onclick = async () => {
    if (await saveBinding()) message('已记住这组源件的预设、包名和下载方式。');
  };
  $('health').onclick = async () => {
    const health = $('health-status');
    $('health').disabled = true;
    health.hidden = false;
    health.dataset.error = 'false';
    health.textContent = '正在检查连接…';
    try {
      const enabled = await checkConnection();
      health.dataset.error = String(!enabled);
      health.textContent = enabled ? '服务可连接，尚未校验密钥。' : '已连接，服务端暂未开启打包。';
    } catch {
      health.dataset.error = 'true';
      health.textContent = '连接失败，请检查网络或转发服务。';
    } finally {
      $('health').disabled = false;
    }
  };
  $('clear-key').onclick = () => {
    $('key').value = '';
    $('key').focus();
  };
  return tasks;
}

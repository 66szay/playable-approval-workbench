import { getExportFolder, pickExportFolder } from '../storage/exports.js';
import { readKey, writeKey } from '../storage/database.js';
import { element } from '../ui/dom.js';
import { engineOf, freezeInputs, packageNames, sourceKey } from './plan.js';
import { scanPresets, loadPreset, channelLabel } from './presets.js';
import { mountAccount } from './settings.js';
import { mountTasks } from './tasks.js';

const $ = (name) => document.getElementById('ch-' + name);
const set = (name, value) => ($(name).textContent = value);
const mode = () => $('mode').value;
const matches = (item) => item.engine === 'universal' || item.engine === engineOf(mode());
function builtins() {
  return window.reviewPackage.channelPresets.map(
    ([name, data]) =>
      new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, { type: 'application/json' }),
  );
}
const independent = () => ['raw', 'unity', 'cocos'].includes(mode());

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
    set('options', '选择项目预设后显示渠道配置。');
    return;
  }
  const groups = cfg.storeLinks.groups;
  const parts = [
    cfg.orientation === 'landscape' ? '横屏' : cfg.orientation === 'portrait' ? '竖屏' : '',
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
// Only the host has access to local settings and the submission client.
export function mountChannels({ source, capture, packageRoot }) {
  let items = [],
    preset = null,
    useBuiltins = false,
    libraryKind = '',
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
  const account = mountAccount((root) => {
    folders.project = root;
    $('dest').querySelector('[value=project]').hidden = !root;
    if (root) $('dest').value = 'project';
    else if ($('dest').value === 'project') $('dest').value = 'package';
    render();
  });
  const tasks = mountTasks({
    credentials: account.credentials,
    prepare,
    destination,
    message,
    warnStorage,
    lock(value) {
      locked = value;
      $('form').disabled = value;
      if (!value && lastRevision !== source().revision) {
        $('submit-only').checked = false;
        $('mode').value = 'html';
        $('file').value = '';
        account.select(packageRoot?.());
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
  const selected = () => items.find((i) => i.id === $('preset').value && matches(i));
  function render() {
    const many = mode() === 'batch';
    const names = list().map((it) => it.name);
    const dest = $('dest').value;
    const folder = folders[dest];
    const submitOnly = $('submit-only').checked;
    const needsFolder = !submitOnly && dest === 'channel' && !folder;
    $('submit').textContent = submitOnly ? '仅提交打包任务' : '一键出渠道包';
    $('file').hidden = !independent();
    $('pick').hidden = dest === 'browser' || dest === 'project' || !supported;
    $('pick').textContent = folder ? '更换目录' : '选目录';
    $('name').placeholder = fallback()?.replace(/\.(?:html?|zip)$/i, '') || '默认使用源文件名';
    set(
      'source',
      independent()
        ? mode() === 'cocos'
          ? '上传所选原始 ZIP，不继承当前 HTML 的调节。'
          : mode() === 'raw'
            ? '上传选定的 HTML / HTM，移除工作台标记的托管预览块。'
            : '上传选定的 Luna HTML，移除工作台标记的托管预览块。'
        : !names.length
          ? '请先在工作台导入试玩。'
          : names.join('、'),
    );
    set('template', many ? '支持 {源名}、{包名}、{序号}，同名自动编号。' : '');
    set(
      'target',
      needsFolder
        ? '请先选择独立渠道目录。'
        : folder
          ? '在「' + folder.name + '」的打包结果中按版本编号保存。'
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
        submitOnly
          ? '仅保存任务编号，本次不下载。'
          : outputs
              .map((name) =>
                folder
                  ? folder.name + ' / 打包结果 / v…_' + engineOf(mode()) + ' /'
                  : needsFolder
                    ? '待选目录 / 打包结果 / v…_' + engineOf(mode()) + ' /'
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
      const loaded = await loadPreset(item, engineOf(mode()));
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
  function options(id = '', explicit = false) {
    const subset = items.filter((it) => matches(it));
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
    if (explicit && subset.length === 1) $('preset').value = subset[0].id;
    else if (subset.some((it) => it.id === id)) $('preset').value = id;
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
      if (restore && (!saved || saved.dest === 'project'))
        $('dest').value = folders.project ? 'project' : 'package';
      await options(old || (saved?.library === libraryKind ? saved.id : ''));
    } finally {
      if (rev === sourceId) {
        reading = false;
        render();
      }
    }
  }
  async function scan(keepId = true, explicit = false) {
    const rev = ++scanId;
    const id = keepId ? $('preset').value : '';
    scanning = true;
    ++loadId;
    items = [];
    preset = null;
    $('errors').hidden = true;
    set('library', '正在读取本地预设…');
    render();
    try {
      const root = files || (!useBuiltins && (await getExportFolder('presets')));
      const data = await scanPresets(root || builtins());
      if (rev !== scanId) return;
      const kind = !root ? 'builtin' : files ? 'files' : 'folder';
      const restoreId = keepId && libraryKind === kind ? id : '';
      libraryKind = kind;
      items = data.items;
      const folder = files ? files[0]?.webkitRelativePath?.split('/')[0] || '临时文件' : root?.name;
      set(
        'library',
        (folder || '内置预设') + ' · ' + items.length + ' 个预设' + (files ? ' · 本次使用' : ''),
      );
      $('errors').hidden = !data.errors.length;
      $('errors').querySelector('p').textContent = data.errors.join('\n');
      if (data.errors.length && !items.length) message(data.errors[0], true);
      await options(restoreId || (keepId && binding?.library === kind ? binding.id : ''), explicit);
    } finally {
      if (rev === scanId) {
        scanning = false;
        render();
      }
    }
  }
  async function loadFolders() {
    const [channel, pack] = await Promise.all(['channel', 'package'].map(getExportFolder));
    Object.assign(folders, { channel, package: pack });
    render();
  }
  async function destination() {
    const kind = $('dest').value;
    if (kind === 'browser') return null;
    const dir = folders[kind];
    if (!dir && kind === 'project') throw Error('请先选择项目目录。');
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
    binding = {
      id: preset.id,
      digest: preset.digest,
      library: libraryKind,
      dest: $('dest').value,
      template: $('name').value,
    };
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
    const dir = $('submit-only').checked ? null : await destination();
    const names = planned(),
      sourceList = list();
    const fresh = await loadPreset(selection, engineOf(current));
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
      message('请核对打包来源和保存位置。');
      const changed = lastRevision !== source().revision;
      if (changed) {
        $('mode').value = 'html';
        $('file').value = '';
        $('submit-only').checked = false;
        await account.select(packageRoot?.());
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
    account.select(independent() ? null : packageRoot?.());
    message('选择与来源匹配的预设。');
    configure().catch(report);
  };
  $('file').onchange = () => {
    account.select(null);
    configure().catch(report);
  };
  $('builtin').onclick = () => {
    files = null;
    useBuiltins = true;
    scan(false).catch(report);
  };
  $('select').onclick = () => $('json').click();
  $('folder').onclick = () => {
    if (supported) pickExportFolder('presets').catch(report);
    else $('files').click();
  };
  for (const kind of ['files', 'json']) {
    $(kind).onchange = () => {
      if (!$(kind).files.length) return;
      files = Array.from($(kind).files);
      $(kind).value = '';
      scan(false, true).catch(report);
    };
  }
  $('pick').onclick = () => pickExportFolder($('dest').value).catch(report);
  window.addEventListener('workbench-folders-changed', ({ detail: { kind } }) => {
    if (kind === 'presets') {
      files = null;
      useBuiltins = false;
      if ($('dialog').open && !locked) scan(false, true).catch(report);
    } else if ($('dialog').open && !locked) loadFolders().catch(report);
  });
  $('name').oninput = render;
  $('dest').onchange = render;
  $('submit-only').onchange = render;
  $('preset').onchange = () => choose().catch(report);
  $('refresh').onclick = () =>
    files ? $(files[0]?.webkitRelativePath ? 'files' : 'json').click() : scan().catch(report);
  $('save').onclick = async () => {
    if (await saveBinding()) message('已记住这组源件的预设、包名和下载方式。');
  };
  return tasks;
}

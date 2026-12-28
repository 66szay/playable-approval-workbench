import { mountChannels } from '../channels/dialog.js';
import { createApprovalDialog } from '../approval/dialog.js';
import { withParams } from '../source/index.js';
import { prepareBatch } from './batch.js';
import { bindInputs, readPackages } from './inputs.js';
import { chooseTarget, downloadJSON, safeName, saveBatch, stem } from './output.js';
import { probeStartup } from './probe.js';

// Full and lite share this coordinator. Package state belongs to one workbench.
export function createPackages({
  profiles: parameterProfiles,
  exportSource,
  reviewFrame,
  request,
  onReport,
  staged,
  changed,
  inProject,
  packageRoot,
  exported,
}) {
  const $ = (id) => document.getElementById('pkg-' + id);
  const showApproval = createApprovalDialog($, downloadJSON, reviewFrame, onReport, request, staged);
  const entries = [],
    profiles = new Map();
  let active,
    switching,
    busy = false,
    revision = 0;

  function status(msg, error = false) {
    $('status').textContent = msg;
    $('status').dataset.error = String(error);
  }

  function row(name, detail, actions) {
    const r = document.createElement('div');
    const title = document.createElement('span');
    const small = document.createElement('small');
    r.className = 'pkg-row';
    title.textContent = name;
    small.textContent = detail;
    title.append(small);
    r.append(title);
    for (const [text, action] of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.disabled = !action || busy;
      b.onclick = () => run(action);
      r.append(b);
    }
    return r;
  }

  function render() {
    $('count').textContent = entries.length + ' 个';
    $('list').replaceChildren(
      ...entries.map((item) => {
        const size = Math.ceil(new Blob([item.html]).size / 1024) + ' KB';
        const detail = (item === active ? '基准 · ' : '') + size + (item.note ? ' · ' + item.note : '');
        const r = row(item.name, detail, [
          [
            item === active ? '已是基准' : inProject() ? '随版本保存' : '设为基准',
            item === active || inProject() ? null : () => choose(item),
          ],
          ['移除', inProject() && item === active ? null : () => remove(item)],
        ]);
        r.setAttribute('aria-current', String(item === active));
        return r;
      }),
    );
    $('profiles').replaceChildren(
      ...Array.from(profiles.values(), (profile) =>
        row(profile.name, Object.keys(profile.values).length + ' 项', [
          [
            '套用',
            async () => {
              const { applied, skipped } = await parameterProfiles.apply(profile);
              status('已套用 ' + applied + ' 项，跳过 ' + skipped + ' 项');
            },
          ],
          ['导出', () => downloadJSON(safeName(profile.name) + '.json', profile)],
          ['移除', () => profiles.delete(profile.name)],
        ]),
      ),
    );
    for (const id of ['apply', 'export', 'save', 'all', 'delta', 'check']) {
      $(id).disabled = busy || !active || (id === 'save' && !window.showSaveFilePicker);
    }
    if (!window.showSaveFilePicker) $('save').title = '当前浏览器没有本地写入权限，请使用导出全部';
  }

  async function run(fn) {
    if (busy) return;
    busy = true;
    render();
    try {
      await fn();
    } catch (error) {
      status(error.name === 'AbortError' ? '已取消保存' : error.message, true);
    } finally {
      busy = false;
      render();
    }
  }

  async function snapshot(readParams = true) {
    const target = active;
    if (!target) throw Error('请先选择基准包');
    let result;
    await exportSource(
      (data) => {
        result = data;
      },
      { readParams },
    );
    if (!result || active !== target || target.name !== result.name) {
      throw Error('请等待基准包加载完成，确认已应用待修改的素材后重试');
    }
    target.html = result.html;
    // The working copy can change many times before a base switch.
    // Only a new import may change the subject of an approval.
    return { ...result, originalHTML: target.originalHTML };
  }

  function open(item) {
    switching = item;
    const input = document.getElementById('file-input');
    const dt = new DataTransfer();
    dt.items.add(new File([item.html], item.name, { type: 'text/html' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function choose(item) {
    if (active) await snapshot();
    open(item);
  }

  function remove(item) {
    const index = entries.indexOf(item);
    if (index < 0) return;
    entries.splice(index, 1);
    changed?.();
    revision++;
    if (item === active) {
      active = null;
      if (entries.length) open(entries[0]);
      else status('已清空批量列表，当前预览仍可单独导出。');
    }
  }

  function opened(html, name, existing) {
    if (existing?.workspace) return;
    revision++;
    if (switching && switching.name === name && html === switching.html) {
      active = switching;
    } else {
      // A normal import starts a new session. Never export an unrelated old game.
      entries.length = 0;
      active = {
        name,
        html,
        originalHTML: existing?.originalHTML ?? html,
        path: existing?.sourcePath || name,
      };
      entries.push(active);
    }
    switching = null;
    $('name').value = stem(name);
    status('');
    render();
  }

  function addProfile(profile) {
    if (
      !profile ||
      (profile.format !== undefined && (profile.format !== 'html-shell-profile' || profile.version !== 1)) ||
      typeof profile.name !== 'string' ||
      !profile.name.trim() ||
      !profile.values ||
      typeof profile.values !== 'object' ||
      Array.isArray(profile.values)
    )
      throw Error('参数方案格式无效');
    if (!Object.keys(profile.values).length) throw Error('没有可保存的参数');
    const base = profile.name;
    for (let i = 2; profiles.has(profile.name); i++) profile.name = base + ' (' + i + ')';
    profiles.set(profile.name, profile);
    status('已保存「' + profile.name + '」，请在关闭页面前导出方案。');
  }

  async function add(files) {
    const before = active;
    const { added, errors } = await readPackages(files, entries);
    if (active !== before) throw Error('基准包发生变化，请重新操作');
    entries.push(...added);
    if (added.length) changed?.();
    if (added.length) revision++;
    if (!active && entries.length) open(entries[0]);
    status(['已添加 ' + added.length + ' 个包', ...errors].join('\n'), errors.length > 0);
  }

  async function batch(mode) {
    const base = active;
    const name = safeName(stem($('name').value.trim() || base.name));
    const handle = mode === 'save' ? await chooseTarget(name, entries.length > 1) : null;
    if (base !== active) throw Error('基准包发生变化，请重新操作');
    const { results, previews, count, note } = await prepare(base, status, mode !== 'apply');
    if (mode !== 'apply') {
      await saveBatch(name, results, handle);
      exported?.(
        Array.from(results, ([item, html]) => ({
          name: results.size > 1 ? safeName(stem(item.name)) + '.html' : name + '.html',
          html,
        })),
      );
    }
    for (const [item, html] of previews) Object.assign(item, { html, note });
    changed?.();
    status(
      (mode === 'apply' ? '已应用' : '已导出') +
        ' ' +
        results.size +
        ' 个包 · ' +
        count +
        ' 项参数 · ' +
        note,
    );
  }

  async function prepare(base, report, forExport) {
    const { params } = await snapshot();
    const { values } = parameterProfiles.create(params, '批量', true);
    const prepared = await prepareBatch({
      entries: [...entries],
      base,
      descriptors: params.descriptors,
      values,
      strict: $('strict').checked,
      writeParams: withParams,
      probe: probeStartup,
      status: report,
      forExport,
    });
    if (base !== active) throw Error('基准包发生变化，请重新操作');
    return prepared;
  }

  const channels = mountChannels({
    packageRoot,
    source: () => ({
      revision,
      active,
      name: $('name').value.trim(),
      entries: [...entries],
    }),
    // Only lock the package editor while producing an immutable copy.
    async capture(batch, report) {
      if (busy || switching || !active) throw Error('请先导入试玩并等待基准包加载完成');
      busy = true;
      render();
      try {
        if (!batch) {
          const { html, name } = await snapshot(false);
          return [{ name, html }];
        }
        const { results } = await prepare(active, report, true);
        return Array.from(results, ([item, html]) => ({ name: item.name, html }));
      } finally {
        busy = false;
        render();
      }
    },
  });

  bindInputs($, run, add, addProfile);
  for (const id of ['all', 'delta']) {
    $(id).onclick = () =>
      run(async () => {
        const { params, name } = await snapshot();
        const title = $('profile-name').value.trim() || stem(name) + '-参数';
        addProfile(parameterProfiles.create(params, title, id === 'delta'));
        $('profile-name').value = '';
      });
  }
  for (const mode of ['apply', 'export', 'save']) $(mode).onclick = () => run(() => batch(mode));
  $('check').onclick = () => run(async () => showApproval(await snapshot()));
  render();
  return {
    opened,
    async resumeApproval(hash) {
      if (busy || !active) throw Error('请先打开这份草稿对应的原件。');
      await showApproval(await snapshot(), hash);
    },
    snapshots(html) {
      return [active, ...entries.filter((item) => item !== active)].filter(Boolean).map((item) => ({
        name: item.originalName || item.name,
        path: item.path || item.name,
        html: item === active ? html : item.html,
        originalHTML: item.originalHTML,
      }));
    },
    resetProfiles() {
      profiles.clear();
      render();
    },
    refresh: render,
    original: () => active?.originalHTML,
    capture(html, name) {
      if (busy || switching || !active || active.name !== name)
        throw Error('请等待包体操作完成或重新选择基准包');
      return {
        entries: entries.map((item) => ({
          name: item.name,
          originalHTML: item.originalHTML,
          html: item === active ? html : item.html,
        })),
        baseIndex: entries.indexOf(active),
      };
    },
    get busy() {
      return busy;
    },
    get channelBusy() {
      return channels.busy;
    },
    get multiple() {
      return entries.length > 1;
    },
    close() {
      revision++;
      active = switching = null;
      entries.length = 0;
      $('name').value = $('profile-name').value = '';
      status('');
      render();
    },
  };
}

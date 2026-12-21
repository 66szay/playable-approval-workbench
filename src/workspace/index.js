import '../packages/worker.js';
import { mountCollaboration } from '../collaboration/panel.js';
import { desktop } from '../collaboration/client.js';
import { mountExports, exportFile } from '../storage/exports.js';
import { mountLibrary } from '../knowledge/panel.js';
import { $, title } from '../ui/dom.js';
import { reviewAssets } from '../assets/workspace.js';
import { createAssetPanel } from '../assets/panel.js';
import { createReviewParamPanel } from '../parameters/panel.js';
import { createPackages } from '../packages/index.js';
import { createQueue } from './queue.js';
import { reloadState, renderedGame } from './render.js';

export function createWorkspace({
  request,
  toast,
  record,
  reload,
  chooseNode,
  beforeExport,
  createMaterialPanel,
  reviewFrame,
  selection,
  loadFile,
  jumpTo,
}) {
  const lite = !createMaterialPanel;
  const panes = lite
    ? ['params', 'assets', 'packages']
    : ['review', 'materials', 'params', 'assets', 'packages'];
  panes.push('codex');
  let collaboration;
  const onEdit = () => collaboration?.changed();
  let state = null,
    savedHtml = null,
    pane = panes[0];
  const current = () => state;
  mountExports();
  const library = mountLibrary(current);
  let projects;
  const commands = createQueue(current, toast, () => projects?.changed());
  const { queue, action } = commands;
  const common = { current, request, chooseNode, setPane, onEdit, ...commands };
  const materials = createMaterialPanel?.({ ...common, visible: () => pane === 'materials' });
  const assets = createAssetPanel({
    ...common,
    visible: () => pane === 'assets',
    record,
    reload,
    restart,
    lite,
  });
  const parameters = createReviewParamPanel({
    onEdit,
    current,
    visible: () => pane === 'params',
    request,
    queue,
    restart,
  });
  const packages = createPackages({
    profiles: parameters.profiles,
    exportSource,
    reviewFrame,
    onReport: (data) => collaboration?.report(data),
    changed: onEdit,
    inProject: () => !!projects?.active,
    packageRoot: () => projects?.packageRoot,
    exported: (rows) => projects?.exported(rows),
  });
  // Compatibility with local scripts. The panels themselves use explicit dependencies.
  window.reviewParamProfiles = parameters.profiles;
  window.exportPlayableSource = exportSource;
  window.reviewPackages = packages;
  // The native shell asks through confirmLeave before closing or switching editions.
  if (!desktop)
    window.addEventListener('beforeunload', (event) => {
      if (!packages.channelBusy) return;
      event.preventDefault();
      event.returnValue = '';
    });

  function restart(s) {
    return reload(renderedGame(s), s.name, reloadState(s));
  }
  function setPane(p) {
    if (!panes.includes(p)) return;
    pane = p;
    document.body.dataset.workspace = p;
    for (const b of document.querySelectorAll('[data-work]'))
      b.setAttribute('aria-pressed', String(b.dataset.work === p));
    for (const k of panes) $(k + '-pane').hidden = k !== p;
    document.querySelector('.inspector').scrollTop = 0;
    if (p === 'materials') materials.refresh();
    if (p === 'params') parameters.schedule();
    if (p === 'assets') assets.refresh();
    if (p === 'packages') packages.refresh();
    if (p === 'codex') collaboration?.show();
    document.dispatchEvent(new Event('workbench-pane'));
  }
  document.querySelectorAll('[data-work]').forEach((b) => (b.onclick = () => setPane(b.dataset.work)));
  setPane(panes[0]);
  function exportHtml(s) {
    beforeExport?.();
    if (s.workspace.pending()) throw Error('请先在换皮资产页应用待预览的修改');
    return renderedGame(s);
  }
  function exportSource(callback, { readParams = true } = {}) {
    if (!state) return toast('请先导入试玩');
    return queue(async (s) => {
      const html = exportHtml(s);
      const params = readParams ? (await request('params', { action: 'list' })).value : null;
      if (state === s)
        return callback({ html, originalHTML: s.originalHTML, name: s.name, workspace: s.workspace, params });
    });
  }
  action('export-game', async (s) => {
    const html = exportHtml(s);
    const name = await exportFile('package', title(s) + '-已调节.html', html, 'text/html;charset=utf-8');
    if (state === s) {
      projects?.exported([{ name, html }]);
      savedHtml = html;
    }
  });
  const sourceInputs = [
    'export-game',
    'workspace-name',
    'shell-reload',
    'asset-refresh',
    'asset-search',
    'model-search',
  ];
  function disableSource() {
    for (const id of [...sourceInputs, 'asset-bind', 'asset-zip', 'asset-import']) $(id).disabled = true;
  }
  disableSource();
  const api = {
    recordChanged(row, session) {
      collaboration?.record(row, session);
    },
    current,
    attachProjects(manager) {
      projects = manager;
    },
    resetProfiles: packages.resetProfiles,
    get multiple() {
      return packages.multiple;
    },
    get packageBusy() {
      return packages.busy;
    },
    async snapshot() {
      const s = current();
      if (!s) throw Error('请先打开试玩');
      await s.sequence.tail;
      if (current()?.sequence !== s.sequence || packages.busy) throw Error('请等待包体操作完成后重试');
      const live = current(),
        html = exportHtml(live);
      const batch = packages.snapshots(html);
      const originalHTML = batch[0]?.originalHTML ?? live.originalHTML;
      const name = live.name,
        path = live.sourcePath || name;
      return {
        name,
        path,
        originalHTML,
        html,
        changed: html !== originalHTML,
        batch: batch.length ? batch : [{ name, path, originalHTML, html }],
        total: batch.length || 1,
        sequence: live.sequence,
      };
    },
    saved(html) {
      savedHtml = html;
    },
    get projects() {
      return projects;
    },
    restart() {
      return queue((s) => {
        beforeExport?.('重玩');
        return restart(s);
      });
    },
    confirmLeave(action) {
      if (!state) return true;
      if (packages.busy) {
        toast('请等待包体操作完成后再' + action);
        return false;
      }
      let changed = state.workspace.pending();
      try {
        beforeExport?.(action);
        if (!changed) changed = renderedGame(state) !== savedHtml;
      } catch {
        // A partially edited field or a failed export should never trap a game.
        changed = true;
      }
      if (!changed && !packages.multiple) return true;
      const warning = [changed && '未导出的试玩修改', packages.multiple && '当前批量包列表']
        .filter(Boolean)
        .join('和');
      return confirm(action + '会清除' + warning + '。是否继续？');
    },
    close() {
      state = savedHtml = null;
      collaboration?.clear();
      packages.close();
      parameters.reset(false);
      disableSource();
      materials?.reset();
      assets.reset();
    },
    layoutEdit(adapter, record) {
      if (!state) return;
      if (record.kind === 'undo') state.layoutEdits.delete(record.undoOf);
      else if (adapter === 'custom' || (adapter === 'dom' && record.target.layoutSelector))
        state.layoutEdits.set(record.id, { adapter, record });
      onEdit();
      projects?.changed();
    },

    restoreEdits(frame) {
      if (!state || !frame.stateOnly) return;
      // Match existing overrides to the new playable branch.
      for (const [id, edit] of state.layoutEdits)
        if (edit.record.elapsedMs > frame.ms) state.layoutEdits.delete(id);
      const historical = new Map(frame.params.map((p) => [p.path, p.value]));
      for (const key of Object.keys(state.params)) {
        if (historical.has(key)) state.params[key] = historical.get(key);
      }
      projects?.changed();
      parameters.schedule();
      onEdit();
    },
    selectNode(node) {
      materials?.selectNode(node);
    },
    open(html, name, existing) {
      if (!existing?.workspace) savedHtml = html;
      state = {
        name,
        sourcePath: existing?.sourcePath || name,
        workspace: existing?.workspace || reviewAssets.create(html, name, existing?.entry),
        config: existing?.config || null,
        originalHTML: existing?.originalHTML || html,
        layoutEdits: existing?.layoutEdits || new Map(),
        params: existing?.params || Object.create(null),
        sequence: existing?.sequence || { tail: Promise.resolve() },
        ready: false,
        groups: [],
        sceneModels: [],
        modelRequest: 0,
      };
      packages.opened(html, name, existing);
      onEdit();
      parameters.reset(Boolean(existing?.workspace));
      for (const id of sourceInputs) $(id).disabled = false;
      materials?.reset();
      assets.reset();
    },
    paramsChanged() {
      parameters.schedule();
    },
    ready(adapter) {
      if (!state) return;
      state.ready = true;
      state.adapter = adapter;
      materials?.ready();
      assets.ready();
      if (pane === 'params') parameters.schedule();
      collaboration?.schedule();
    },
  };
  const capture = {
    original: packages.original,
    get busy() {
      return packages.busy;
    },
    async snapshot() {
      const source = state;
      if (!source?.ready) throw Error('请等待试玩加载完成');
      await source.sequence.tail;
      if (source !== state) throw Error('已切换试玩，请重试');
      const html = exportHtml(source);
      const { value: params } = await request('params', { action: 'list' });
      if (source !== state) throw Error('读取参数时试玩已切换');
      return {
        ...packages.capture(html, source.name),
        params,
        changes: parameters.profiles.create(params, '协同', true).values,
      };
    },
  };
  collaboration = mountCollaboration({
    current,
    request,
    reviewFrame,
    selection,
    capture,
    setPane,
    async confirmLeave(action) {
      if (
        packages.channelBusy &&
        !confirm(action + '会中断渠道任务的本地等待和下载，剩余包体将不再提交。已提交的任务可能继续运行。是否继续？')
      )
        return false;
      return (await (projects?.prepareExit(action) ?? true)) && api.confirmLeave(action);
    },
    toast,
    library,
    jumpTo,
    managedProject: () => !!projects?.active,
    async playCard(item, read) {
      if (projects?.active) return projects.playCard(item, read);
      const prior = current();
      const content = await read();
      if (projects?.active || current() !== prior) return;
      if (api.confirmLeave('试玩')) return loadFile(new File([content], item.name, { type: 'text/html' }));
    },
    load(file) {
      if (api.confirmLeave('载入候选')) return loadFile(file);
    },
  });
  return api;
}

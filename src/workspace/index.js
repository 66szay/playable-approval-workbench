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
}) {
  const lite = !createMaterialPanel;
  const panes = lite
    ? ['params', 'assets', 'packages']
    : ['review', 'materials', 'params', 'assets', 'packages'];
  let state = null,
    savedHtml = null,
    pane = panes[0];
  const current = () => state;
  mountExports();
  mountLibrary(current);
  let projects;
  const commands = createQueue(current, toast,()=>projects?.changed());
  const { queue, action } = commands;
  const common = { current, request, chooseNode, setPane, ...commands };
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
    current,
    visible: () => pane === 'params',
    request,
    queue,
    restart,
  });
  const packages = createPackages({ profiles: parameters.profiles, exportSource, reviewFrame,
    inProject:()=>!!projects?.active, exported:rows=>projects?.exported(rows) });
  // Compatibility with local scripts. The panels themselves use explicit dependencies.
  window.reviewParamProfiles = parameters.profiles;
  window.exportPlayableSource = exportSource;
  window.reviewPackages = packages;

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
  }
  document.querySelectorAll('[data-work]').forEach((b) => (b.onclick = () => setPane(b.dataset.work)));
  setPane(panes[0]);
  function exportHtml(s) {
    beforeExport?.();
    if (s.workspace.pending()) throw Error('请先在换皮资产页应用待预览的修改');
    return renderedGame(s);
  }
  function exportSource(callback) {
    if (!state) return toast('请先导入试玩');
    return queue(async (s) => {
      const html = exportHtml(s);
      const { value: params } = await request('params', { action: 'list' });
      if (state === s)
        return callback({ html, originalHTML: s.originalHTML, name: s.name, workspace: s.workspace, params });
    });
  }
  action('export-game', async (s) => {
    const html = exportHtml(s);
    const name=await exportFile('package', title(s) + '-已调节.html', html, 'text/html;charset=utf-8');
    if (state === s) {
      projects?.exported([{name,html}]);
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
  return {
    current,
    attachProjects(manager) { projects=manager; },
    resetProfiles:packages.resetProfiles,
    get multiple() { return packages.multiple; },
    get packageBusy() { return packages.busy; },
    async snapshot() {
      const s=current();
      if(!s) throw Error('请先打开试玩');
      await s.sequence.tail;
      if(current()?.sequence!==s.sequence||packages.busy) throw Error('请等待包体操作完成后重试');
      const live=current(),html=exportHtml(live);
      const batch=packages.snapshots(html);
      const originalHTML=batch[0]?.originalHTML??live.originalHTML;
      const name=live.name,path=live.sourcePath||name;
      return {name,path,originalHTML,html,changed:html!==originalHTML,
        batch:batch.length?batch:[{name,path,originalHTML,html}],total:batch.length||1,sequence:live.sequence};
    },
    saved(html) { savedHtml=html; },
    get projects() { return projects; },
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
      projects?.changed();
    },

    restoreEdits(frame) {
      if (!state || !frame.stateOnly) return;
      // Match existing overrides to the new playable branch.
      for (const [id, edit] of state.layoutEdits)
        if (edit.record.elapsedMs > frame.ms) state.layoutEdits.delete(id);
      const historical = new Map(frame.params.map(p => [p.path,p.value]));
      for (const key of Object.keys(state.params)) {
        if(historical.has(key)) state.params[key]=historical.get(key);
      }
      projects?.changed();
      parameters.schedule();
    },
    selectNode(node) {
      materials?.selectNode(node);
    },
    open(html, name, existing) {
      if (!existing?.workspace) savedHtml = html;
      state = {
        name,
        sourcePath:existing?.sourcePath||name,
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
    },
  };
}

import { uid } from '../host/bridge.js';
import { download } from '../ui/dom.js';
import { outputName } from '../storage/exports.js';
import { hash, limits, textDecoder } from '../knowledge/zip.js';
import { project, logEvent, locate, contents, short } from './model.js';
import {
  openFolder,
  openRecent,
  newStore,
  collectAll,
  browserExists,
  commit,
  unpackProject,
  backup,
  objectBytes,
  readContent,
} from './storage.js';
import { scan, importRows } from './import.js';
import { appendRecord, classifyReport, recordSubject } from './records.js';
import { importSnapshot } from './editing.js';
import { ID, hint, esc, row, when } from './ui.js';

export const value = (id) => ID(id)?.value.trim() || '';
export const checked = (id) => !!ID(id)?.checked;
export function transfer(c) {
  const { go, change, activate, notice, editing, api } = c;
  const progress = (i, n) => notice('校验文件 · ' + i + ' / ' + n);
  const writing = (i, n) => notice(i < n ? '目录写入并回读 · ' + i + ' / ' + n : '保存工程清单…');
  function folderLabel() {
    ID('folder-name').textContent = c.folder ? c.folder.name + ' / .workbench' : '此浏览器 · 本机保存';
    ID('store-help').textContent = c.folder
      ? '在所选目录下新建 .workbench，保留已有源文件与构建目录。'
      : '长期维护建议选目录。浏览器数据清除前，请先导出工程备份。';
    const clear = ID('dialog').querySelector('[data-pj=unpick]');
    if (clear) clear.hidden = !c.folder;
  }
  const pick = () => window.showDirectoryPicker({ mode: 'readwrite', id: 'playable-project' });
  function toggleMode() {
    if (!ID('mode')) return;
    ID('version-title').disabled = ID('mode').value !== 'one';
    const selected = c.scan.files.filter((f) => c.chosen.has(f.sha256));
    const chosen = c.scan.files[Number(document.querySelector('input[name=pj-focus]:checked')?.value)];
    const count = new Set(
      selected.map((f) =>
        value('mode') === 'one' ? 'all' : (value('mode') === 'group' && f.group) || f.sha256,
      ),
    ).size;
    ID('summary').textContent =
      '计划登记 ' +
      count +
      ' 个版本 · ' +
      selected.length +
      ' 份包体' +
      (chosen ? '　/　工作包 ' + chosen.name : '');
  }
  function scanStep(next) {
    if (next && !c.chosen.size && (c.adding || c.scan.files.length)) throw Error('请至少选择一份试玩包体');
    const footer = ID('footer');
    ID('choices').hidden = next;
    ID('ownership').hidden = !next;
    for (const btn of footer.querySelectorAll('button'))
      btn.hidden = next !== ['scan-prev', 'confirm-scan'].includes(btn.dataset.pj);
    for (const [i, step] of [...ID('page').querySelectorAll('.pj-steps span')].entries()) {
      if (i === Number(next)) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    }
    if (!ID('mode')) ID('summary').textContent = '只建立工程并保留关联信息，不创建空版本。';
    toggleMode();
    ID('page').scrollTop = 0;
  }
  async function readFiles(files, adding) {
    if (files.length === 1 && /\.playproj\.zip$/i.test(files[0].name)) return unpack(files[0]);
    if (!ID('dialog').open) go(adding ? 'add' : 'import');
    c.folder = null;
    c.adding = adding;
    const result = await scan(files, (label, path) => notice(label + ' · ' + path.slice(-80)));
    c.scan = result;
    c.chosen = new Set(result.files.filter((f) => f.kind === '可试玩').map((f) => f.sha256));
    go('scan', true);
    notice('');
  }
  async function unpack(file) {
    if (!ID('dialog').open) go('open');
    c.folder = null;
    c.restored = await unpackProject(file, progress);
    const doc = c.restored.doc;
    c.restored.copy =
      (await browserExists(doc.id).catch(() => false)) ||
      c.recent.some((r) => r.id === doc.id) ||
      c.ref?.doc.id === doc.id;
    go('copy', true);
    notice('');
  }
  async function create() {
    const converting = c.page === 'convert';
    const doc = project({
      name: value('name'),
      engine: value('engine'),
      source: value('source'),
      brief: value('brief'),
    });
    const blobs = new Map();
    if (!converting && !editing.canLeave()) return;
    if (converting) {
      if (c.temp.sequence !== c.host.current()?.sequence) throw Error('当前试玩已切换，请重新选择');
      if (
        c.temp.total > 1 &&
        !checked('include') &&
        !confirm('其余批量包不纳入工程，关闭后列表会清空。继续？')
      )
        return;
      await importSnapshot(doc, c.temp, checked('include'), blobs);
    }
    logEvent(doc, converting ? '由当前试玩转为工程' : '创建空白工程');
    if (!converting) await editing.flush(true);
    const ref = await commit(newStore(doc, c.folder), doc, blobs, writing);
    if (converting) api.archived?.(c.temp.session);
    await activate(ref, true);
    if (converting) notice('已保存原件和本次会话。点击包体即可继续编辑。');
  }
  async function confirmScan() {
    const a = c.scan;
    const rows = a.files.filter((f) => c.chosen.has(f.sha256));
    if (!rows.length && (c.adding || a.files.length)) throw Error('请至少选择一份试玩包体');
    if (!editing.canLeave()) return;
    await editing.flush(true);
    const doc = c.adding
      ? structuredClone(c.ref.doc)
      : project({
          name: value('name'),
          engine: value('engine'),
          source: value('source'),
          brief: value('brief'),
        });
    if (c.adding && doc.engine === 'auto') doc.engine = a.engine;
    const blobs = new Map();
    const focus = a.files[Number(document.querySelector('input[name=pj-focus]:checked')?.value)];
    if (rows.length && !rows.includes(focus)) throw Error('请选择一份工作包');
    const settings = {
      mode: value('mode'),
      title: value('mode') === 'one' ? value('version-title') : '',
      focus: focus?.sha256,
      branch: value('branch') || '主线',
      parentId: value('parent') || null,
      note: value('note'),
      source: a.source,
    };
    await importRows(doc, rows, settings, blobs, progress);
    const ref = await commit(c.adding ? c.ref : newStore(doc, c.folder), doc, blobs, writing);
    if (c.adding) {
      await editing.unmount(true);
      c.scan = null;
      c.folder = null;
      c.selected = locate(doc, doc.current).version.id;
      c.tab = 'packages';
      c.refresh();
      go('versions');
    } else await activate(ref, true);
    notice('已纳入 ' + rows.length + ' 份内容，原目录保持原样。');
  }
  function updateChosen() {
    const inputs = [...ID('page').querySelectorAll('[data-pick]')];
    const radios = [...ID('page').querySelectorAll('[name=pj-focus]')];
    const selected = c.chosen;
    inputs.forEach((el, i) => {
      el.checked = selected.has(c.scan.files[i].sha256);
    });
    if (!radios.some((r, i) => r.checked && inputs[i].checked)) {
      const first = inputs.findIndex((el) => el.checked);
      if (first >= 0) radios[first].checked = true;
      else
        radios.forEach((r) => {
          r.checked = false;
        });
    }
    ID('pick-count').textContent = '已选 ' + selected.size + ' 份';
  }
  async function readRecord(file) {
    if (file.size > limits.manifest) throw Error('附件过大');
    const raw = new Uint8Array(await file.arrayBuffer());
    let report;
    try {
      report = JSON.parse(textDecoder.decode(raw));
    } catch {
      throw Error('请选择有效的 JSON');
    }
    if (!report || typeof report !== 'object' || Array.isArray(report)) throw Error('附件必须是 JSON 对象');
    const subject = recordSubject(report),
      doc = c.ref.doc;
    const match = doc.versions.flatMap((v) => v.packages).filter((f) => f.sha256 === subject);
    const item = match.find((f) => f.id === c.bound) || match[0] || locate(doc, doc.current).item;
    c.attachment = { id: item.id, subject, name: file.name, raw, report };
    go('attach', true);
  }
  async function readRecordDetail(id) {
    const record = c.ref.doc.records.find((r) => r.id === id);
    const raw = await readContent(c.ref, record);
    const data = JSON.parse(textDecoder.decode(raw));
    let body = row('原件 SHA-256', record.subject) + row('登记时间', when(record.at));
    if (record.preview)
      body += row('预览副本', record.preview.sha256) + hint('保存这次记录时的可导出修改，不包含运行时状态。');
    const session = data.sessions?.find?.((r) => r.id === data.activeSessionId);
    if (Array.isArray(session?.records)) {
      body += session.records
        .filter((r) => r && r.kind !== 'load')
        .map((r) => {
          const shot = r.screenshot?.dataUrl;
          return (
            '<div class="pj-box">' +
            hint(when(r.at) + ' · ' + r.kind) +
            '<p class="pj-note">' +
            esc(r.text || r.target?.name || r.kind) +
            '</p>' +
            (typeof shot === 'string' && /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(shot)
              ? '<img class="pj-record-img" src="' + shot + '" alt="批注截图">'
              : '') +
            '</div>'
          );
        })
        .join('');
      if (session.draft) body += row('文字草稿', session.draft);
    } else {
      body += '<pre class="pj-json">' + esc(JSON.stringify(data, null, 2).slice(0, 18000)) + '</pre>';
      if (raw.length > 18000) body += hint('完整数据请导出 JSON 查看。');
    }
    c.reading = { record, body };
    go('record-detail', true);
  }
  async function check() {
    await editing.flush(true);
    c.report = [];
    c.verified = 0;
    const doc = c.ref.doc,
      all = contents(doc);
    const refs = [
      ...doc.versions.flatMap((v) => v.packages),
      ...doc.records,
      ...doc.drafts,
      ...doc.log.filter((e) => e.file).map((e) => e.file),
    ];
    for (const [sha, size] of all) {
      progress(++c.verified, all.size);
      try {
        await objectBytes(c.ref, sha, size);
      } catch (e) {
        c.report.push({
          sha,
          message: e.message,
          label: refs.find((f) => f.sha256 === sha)?.name || short(sha),
        });
      }
    }
    notice('');
    if (c.page === 'verify') c.redraw();
    else go('verify', true);
  }
  async function repair(file) {
    if (file.size > limits.file) throw Error('文件过大');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if ((await hash(bytes)) !== c.repairId) throw Error('文件内容不匹配，未替换任何原件');
    await change((doc, blobs) => {
      blobs.set(c.repairId, new Blob([bytes]));
      logEvent(doc, '重新关联原件 · ' + short(c.repairId));
    });
    await check();
  }
  async function execute(id, key) {
    switch (id) {
      case 'scan-next':
      case 'scan-prev':
        return scanStep(id === 'scan-next');
      case 'tool-download':
        download('project_versions.py', window.reviewVersionTool, 'text/plain;charset=utf-8');
        return;
      case 'folder':
      case 'files':
      case 'archive-file':
        ID(id === 'archive-file' ? 'archive' : id).click();
        return;
      case 'portable':
        ID('archive').click();
        return;
      case 'disk': {
        const dir = await pick();
        await editing.flush(true);
        return activate(await openFolder(dir));
      }
      case 'pick':
        c.folder = await pick();
        folderLabel();
        return;
      case 'unpick':
        c.folder = null;
        folderLabel();
        return;
      case 'create':
        return create();
      case 'confirm-scan':
        return confirmScan();
      case 'choose-normal':
      case 'choose-none':
      case 'choose-all':
        for (const input of ID('page').querySelectorAll('.pj-scan-row:not([hidden]) [data-pick]')) {
          const f = c.scan.files[Number(input.dataset.pick)];
          if (id === 'choose-all' || (id === 'choose-normal' && f.kind === '可试玩')) c.chosen.add(f.sha256);
          else c.chosen.delete(f.sha256);
        }
        updateChosen();
        return;
      case 'unpack': {
        if (!editing.canLeave()) return;
        await editing.flush(true);
        const doc = structuredClone(c.restored.doc);
        if (c.restored.copy) {
          doc.copiedFrom = doc.id;
          doc.id = uid();
          doc.name = doc.name.slice(0, 114) + ' · 副本';
        }
        doc.generation = 0;
        logEvent(doc, '从已校验的工程备份恢复');
        const restored = await commit(newStore(doc, c.folder), doc, c.restored.blobs, writing);
        await activate(restored, true);
        notice('备份已恢复。请确认来源可信后再打开试玩。');
        return;
      }
      case 'move-to-disk': {
        const dir = await pick();
        await editing.flush(true);
        const doc = structuredClone(c.ref.doc),
          blobs = new Map();
        await collectAll(c.ref, progress, (sha, data) => blobs.set(sha, new Blob([data])));
        doc.generation = 0;
        logEvent(doc, '从浏览器另存到工程目录');
        c.ref = await commit(newStore(doc, dir), doc, blobs, writing);
        c.refresh();
        c.redraw();
        notice('已切换到目录。浏览器中的旧副本单独保留，不再同步。');
        return;
      }
      case 'reload-project':
      case 'reload-latest': {
        if (id === 'reload-latest') {
          if (!confirm('重新打开最新工程将放弃本窗口未保存的修改。确认已经备份并继续？')) return;
          api.archived?.(c.unsaved.session);
        } else await editing.flush(true);
        const ref = c.ref.folder ? await openFolder(c.ref.folder) : await openRecent(c.ref.key);
        return activate(ref, id === 'reload-latest');
      }
      case 'rescue-html': {
        download(outputName('未暂存-' + c.unsaved.name), c.unsaved.html, 'text/html;charset=utf-8');
        notice('已发起当前试玩副本下载。');
        return;
      }
      case 'rescue': {
        const draft = c.unsaved;
        const blob = await backup(draft.ref, progress, draft);
        download(outputName(draft.doc.name + '-恢复副本.playproj.zip'), blob, 'application/zip');
        notice('已发起备份下载。请保留副本，再重新读取最新工程。');
        return;
      }
      case 'backup': {
        await editing.flush(true);
        const blob = await backup(c.ref, progress);
        download(outputName(c.ref.doc.name + '.playproj.zip'), blob, 'application/zip');
        notice('已校验并发起工程备份下载。未包含外部源码。');
        return;
      }
      case 'attach':
        ID('evidence').click();
        return;
      case 'confirm-attach': {
        const a = c.attachment;
        const packageId = value('package');
        await change((doc, blobs) =>
          appendRecord(doc, blobs, packageId, classifyReport(a.report), a.name, a.report, a.raw),
        );
        c.selected = locate(c.ref.doc, packageId).version.id;
        c.attachment = null;
        c.tab = 'reviews';
        go('versions');
        return;
      }
      case 'inspect-record':
        return readRecordDetail(key);
      case 'review-preview': {
        const r = c.ref.doc.records.find((r) => r.id === key);
        download(
          outputName('审阅副本-' + locate(c.ref.doc, r.packageId).item.name),
          await readContent(c.ref, r.preview),
          'text/html;charset=utf-8',
        );
        return;
      }
      case 'download-record': {
        const r = c.ref.doc.records.find((r) => r.id === key);
        download(outputName(r.name), await readContent(c.ref, r), 'application/json');
        return;
      }
      case 'check':
        return check();
      case 'repair':
        c.repairId = key;
        ID('repair').click();
        return;
      default:
        throw Error('未知的工程操作 · ' + id);
    }
  }
  return {
    execute,
    check,
    readFiles,
    unpack,
    folderLabel,
    toggleMode,
    readRecord,
    repair,
    updateChosen,
    scanStep,
  };
}

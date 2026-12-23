import { download } from '../ui/dom.js';
import { outputName } from '../storage/exports.js';
import {
  addVersion,
  createDelivery,
  locate,
  logEvent,
  number,
  restoreVersion,
  setParent,
  versionOf,
  suggestBranch,
} from './model.js';
import { archiveSession } from './records.js';
import {
  newStore,
  projectDirectory,
  commit,
  readContent,
  deliveryZip,
  deliveryFolder,
  forgetFolder,
} from './storage.js';
import { capture, versionFiles, sample } from './editing.js';
import { transfer, value, checked } from './transfer.js';
import { ID, hint, row } from './ui.js';
import { diff } from './diff.js';

export function actions(c) {
  const { go, redraw, notice, host, api, activate, change, editing } = c;
  const io = transfer(c);
  function toggle(target) {
    if (target.matches('[data-pick],[name="pj-focus"]')) {
      const file = c.scan.files[Number(target.dataset.pick ?? target.value)];
      if (target.checked) c.chosen.add(file.sha256);
      else c.chosen.delete(file.sha256);
      io.updateChosen();
    }
    if (target.id === 'pj-engine' && ID('cocos-help')) ID('cocos-help').hidden = target.value !== 'cocos';
    if (target.id === 'pj-mode') io.toggleMode();
    if (target.id === 'pj-parent' && c.page === 'scan' && c.adding) {
      ID('branch').value = suggestBranch(c.ref.doc, versionOf(c.ref.doc, target.value));
    }
    if (target.matches('[data-cart]')) {
      if (target.checked) c.cart.add(target.dataset.cart);
      else c.cart.delete(target.dataset.cart);
      const button = ID('page').querySelector('[data-pj=new-delivery]');
      button.textContent = '创建交付单 · ' + c.cart.size;
      button.disabled = !c.cart.size;
      ID('page').querySelector('[data-pj=basket].pj-option span').textContent = '已选 ' + c.cart.size + ' 份';
      ID('nav').querySelector('[data-pj=deliveries]').lastChild.textContent =
        '交付清单' + (c.cart.size ? ' · ' + c.cart.size : '');
    }
  }
  async function commitVersion() {
    const doc = structuredClone(c.ref.doc);
    const old = locate(doc, doc.current);
    const fork = c.page === 'fork';
    const base = fork ? versionOf(doc, c.selected) : old.version;
    const branch = value('branch');
    if (!branch) throw Error('请填写分支名');
    if ((fork || base.branch !== branch) && doc.versions.some((v) => v.branch === branch))
      throw Error('分支名已存在，请使用其他名称');
    if (
      !fork &&
      base.branch === branch &&
      doc.versions.some((v) => v.parentId === base.id && v.branch === branch)
    )
      throw Error('此版本已有后续主线，请为新方案指定独立分支');
    const blobs = new Map();
    if (!fork && c.temp.sequence !== host.current()?.sequence)
      throw Error('试玩已发生切换，请重新打开保存页');
    if (
      !fork &&
      c.temp.total > 1 &&
      !checked('include') &&
      !confirm('只保存工作包，其他批量包将清空。确认继续？')
    )
      return;
    if (fork && !editing.canLeave()) return;
    const files = fork
      ? base.packages.map((f) => ({ ...f, inputs: [f.id] }))
      : await versionFiles(doc, c.temp, checked('include'), blobs, value('spec'));
    if (!fork) await archiveSession(doc, blobs, doc.current, c.temp.session);
    const next = addVersion(
      doc,
      {
        title: value('version-title'),
        note: value('note'),
        source: value('source'),
        author: value('author'),
        kind: fork ? 'branch' : 'edit',
        branch,
        parentId: base.id,
      },
      files,
    );
    if (!fork) doc.drafts = doc.drafts.filter((d) => d.packageId !== old.item.id);
    await commit(c.ref, doc, blobs);
    if (!fork) {
      c.author = value('author');
      api.archived?.(c.temp.session);
    }
    await editing.unmount(true);
    c.selected = next.id;
    c.tab = 'packages';
    c.refresh();
    go('versions');
    if (fork) notice('分支已创建，原分支及草稿均已保留。');
    else {
      c.temp = null;
      await editing.launch(doc.current);
      api.toast('已保存 ' + number(next) + ' · ' + next.title);
    }
  }
  function cart(id) {
    if (c.cart.has(id)) c.cart.delete(id);
    else c.cart.add(id);
    redraw(true);
  }
  async function action(id, key) {
    const doc = c.ref?.doc;
    switch (id) {
      case 'new':
      case 'open':
      case 'import':
      case 'add':
      case 'log':
      case 'relation':
      case 'new-delivery':
      case 'describe':
        c.folder = null;
        go(id, true);
        return;
      case 'convert':
      case 'save':
        if (id === 'save') await editing.flush(true);
        c.temp = await capture(host, api);
        c.folder = null;
        go(id, true);
        return;
      case 'fork':
      case 'restore':
        await editing.flush(true);
        go(id, true);
        return;
      case 'commit-version':
        return commitVersion();
      case 'example': {
        await c.recents();
        const existing = c.recent.find((r) => (r.example || r.doc?.example) && !r.archived);
        if (existing) return io.resume(existing.key);
        if (!editing.canLeave()) return;
        await editing.flush(true);
        const parent = await io.defaultParent();
        const { doc, blobs } = await sample();
        doc.example = true;
        await activate(
          await commit(newStore(doc, await projectDirectory(parent, doc.name)), doc, blobs),
          true,
        );
        notice('已建立可编辑的本机示例。试试对比 v2 和 v3，或查看交付清单。');
        return;
      }
      case 'recent':
        await c.recents();
        go('recent', true);
        return;
      case 'forget':
        if (confirm('仅从最近列表移除该目录快捷方式？工程文件将保留。')) {
          await forgetFolder(key);
          await c.recents();
          redraw();
        }
        return;
      case 'resume':
        if (c.ref?.key === key) {
          c.tab = 'packages';
          go('versions');
          return;
        }
        await editing.flush(true);
        await io.resume(key);
        return;
      case 'home':
      case 'leave':
        return activate(null);
      case 'empty':
        document.body.removeAttribute('data-launch');
        c.refresh();
        return;
      case 'preview':
        return editing.launch(key);
      case 'versions':
      case 'activity':
      case 'settings':
      case 'deliveries':
        if (id === 'versions') c.tab = 'packages';
        if (id === 'deliveries' && c.cart.size) c.delivery = null;
        go(id);
        return;
      case 'select':
        c.selected = key;
        c.tab = 'packages';
        go('versions');
        return;
      case 'tab':
        c.tab = key;
        redraw(true);
        return;
      case 'diff': {
        const [a, b] = key.split(':').map((id) => locate(doc, id));
        const changes = await diff(c.ref, a.item, b.item);
        c.diff =
          row('原版', number(a.version) + ' · ' + a.item.name) +
          row('本版', number(b.version) + ' · ' + b.item.name) +
          hint('读取清单默认值与工作台保存的参数、布局字段。无法识别的脚本和运行时状态不参与对比。') +
          (changes.length
            ? '<div class="pj-box">' +
              changes.map((v) => row(v.key, v.before + ' → ' + v.after)).join('') +
              '</div>'
            : hint('未检测到可读字段差异。'));
        go('diff', true);
        return;
      }
      case 'update-description': {
        await change((d) => {
          const v = versionOf(d, c.selected);
          const fields = {
            title: value('version-title'),
            note: value('note'),
            source: value('source'),
            author: value('author'),
          };
          const previous = { title: v.title, note: v.note, source: v.source, author: v.author };
          if (JSON.stringify(fields) === JSON.stringify(previous)) return false;
          logEvent(d, '整理版本信息 · ' + v.title + ' → ' + fields.title, v.id);
          Object.assign(d.log.at(-1), { previous, updated: fields });
          Object.assign(v, fields);
        });
        go('versions');
        return;
      }
      case 'history-file': {
        const f = doc.log.find((e) => e.id === key).file;
        download(outputName(f.name), await readContent(c.ref, f), 'text/html;charset=utf-8');
        notice('已从历史记录取回当时导出的实际文件。');
        return;
      }
      case 'original':
      case 'draft-file': {
        const { item } = locate(doc, key);
        const draft = id === 'draft-file';
        const source = draft ? doc.drafts.find((d) => d.packageId === key) : item;
        download(
          outputName((draft ? '草稿-' : '') + item.name),
          await readContent(c.ref, source),
          'text/html;charset=utf-8',
        );
        await change((d) =>
          logEvent(
            d,
            '导出' + (draft ? '草稿' : '原件') + ' · ' + item.name + ' · ' + source.sha256.slice(0, 12),
            locate(d, key).version.id,
          ),
        );
        notice('已核对文件指纹并发起下载。');
        return;
      }
      case 'copy-sha':
        await navigator.clipboard.writeText(locate(doc, key).item.sha256);
        notice('已复制完整 SHA-256。');
        return;
      case 'discard': {
        if (!confirm('放弃这份包体的草稿并保留原始版本？')) return;
        const editingHere = c.bound === key;
        if (editingHere) await editing.unmount();
        await change((d) => {
          d.drafts = d.drafts.filter((r) => r.packageId !== key);
          logEvent(d, '已放弃草稿 · ' + locate(d, key).item.name, locate(d, key).version.id);
        });
        redraw(true);
        return;
      }
      case 'reparent': {
        const choice = value('parent');
        await change((d) =>
          setParent(
            d,
            versionOf(d, c.selected),
            ['unknown', 'root'].includes(choice) ? null : choice,
            value('reason'),
            choice === 'root',
          ),
        );
        go('versions');
        notice('已修订来源，改动已写入开发记录。');
        return;
      }
      case 'recover': {
        if (!editing.canLeave()) return;
        let target;
        await change((d) => {
          target = restoreVersion(d, versionOf(d, c.selected), locate(d, d.current).version, value('reason'));
        });
        await editing.unmount(true);
        c.selected = target.id;
        c.tab = 'packages';
        go('versions');
        c.refresh();
        notice('已创建恢复版本，历史版本保留。');
        return;
      }
      case 'cart':
        return cart(key);
      case 'all-cart':
        for (const f of versionOf(doc, c.selected).packages) c.cart.add(f.id);
        redraw(true);
        return;
      case 'clear-cart':
        c.cart.clear();
        redraw(true);
        return;
      case 'basket':
        c.delivery = null;
        go('deliveries');
        return;
      case 'delivery':
        c.delivery = key;
        go('deliveries');
        return;
      case 'freeze': {
        for (const id of c.cart) await readContent(c.ref, locate(doc, id).item);
        let delivery;
        await change((d) => {
          delivery = createDelivery(d, c.cart, value('version-title'), value('note'));
        });
        c.cart.clear();
        c.delivery = delivery.id;
        go('deliveries');
        notice('清单已冻结，可下载经指纹核对的交付 ZIP。');
        return;
      }
      case 'folder-delivery': {
        const entry = doc.deliveries.find((d) => d.id === key);
        const path = await deliveryFolder(c.ref, entry, (i, n) =>
          notice('逐份回读交付文件 · ' + i + ' / ' + n),
        );
        await change((d) => logEvent(d, '已写入并校验交付目录 · ' + path));
        notice('已写入并核验 ' + c.ref.folder.name + '/' + path);
        return;
      }
      case 'export-delivery': {
        const entry = doc.deliveries.find((d) => d.id === key);
        const file = await deliveryZip(c.ref, entry);
        const name = outputName('D' + String(entry.seq).padStart(3, '0') + '-' + entry.title + '.zip');
        download(name, file, 'application/zip');
        await change((d) => logEvent(d, '发起交付 ZIP 下载 · ' + name));
        notice('文件校验通过，已发起下载。');
        return;
      }
      case 'record-log':
        if (!value('note')) throw Error('请填写开发记录');
        await change((d) => logEvent(d, value('note'), value('log-ref') || null));
        go('activity');
        return;
      case 'update':
        await change((d) => {
          Object.assign(d, {
            name: value('name'),
            source: value('source'),
            brief: value('brief'),
            engine: value('engine'),
          });
          logEvent(d, '更新工程信息 · ' + d.name);
        });
        redraw();
        notice('工程信息已保存。');
        return;
      case 'archive':
        await change((d) => {
          d.archived = !d.archived;
          logEvent(d, d.archived ? '归档工程' : '恢复工程');
        });
        redraw();
        notice(c.ref.doc.archived ? '工程已归档，可从「管理全部」恢复。' : '工程已恢复到最近列表。');
        return;
      default:
        return io.execute(id, key);
    }
  }
  return { ...io, action, toggle };
}

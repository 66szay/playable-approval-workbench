import { project, now, putContent, locate, addVersion, htmlText, createDelivery } from './model.js';
import { readContent, readPlayable, commit } from './storage.js';
import { isStageLink, stageLinkHint, stagePreview } from '../source/stages.js';
import { detectEngine } from './import.js';
import { archiveSession } from './records.js';
import { withParams } from '../source/parameters.js';
import { examplePreview } from './example-preview.js';

export async function sample() {
  const href = document.querySelector('a[download="approval-demo.html"]')?.href;
  if (!href) throw Error('找不到内置练习');
  const original = htmlText(Uint8Array.from(atob(href.split(',')[1]), (c) => c.charCodeAt(0)));
  if (!original.includes('reward.points')) throw Error('请使用内置审批练习');
  const doc = project({
    name: '积分领取 · 示例工程',
    engine: 'html',
    brief: '练习保存、分支和跨版本交付。示例可以自由修改。',
  });
  const blobs = new Map();
  const file = async (name, params, base) => ({
    name: name + '.html',
    spec: name,
    inputs: base ? [base.id] : [],
    ...(await putContent(blobs, examplePreview(withParams(original, params)))),
  });
  const info = (title, note, parent, branch = '主线') => ({
    title,
    note,
    branch,
    kind: 'demo',
    source: '工作台内置积分练习',
    parentId: parent?.id,
  });
  const one = addVersion(doc, info('v1 初始玩法', '每次领取 2 分。'), [await file('积分领取', {})]);
  const two = addVersion(doc, info('v2 两档奖励', '标准版每次领取 5 分，快速版每次领取 10 分。', one), [
    await file('标准版', { 'reward.points': 5 }, one.packages[0]),
    await file('快速版', { 'reward.points': 10 }, one.packages[0]),
  ]);
  const three = addVersion(
    doc,
    info('v3 调整反馈', '快速版将反馈时长改为 0.5 秒，标准版继续沿用 v2。', two),
    [await file('快速版', { 'reward.points': 10, 'feedback.duration': 0.5 }, two.packages[1])],
  );
  addVersion(
    doc,
    info('试验 · 开局送分', '从 v2 的标准版试做，开局赠送 20 分。', two, '开局试验'),
    [await file('开局赠分', { 'round.initial': 20, 'reward.points': 5 }, two.packages[0])],
    false,
  );
  createDelivery(doc, [two.packages[0].id, three.packages[0].id], '示例 · 标准与快速两包');
  return { doc, blobs };
}

export async function capture(host, api) {
  const temp = await host.snapshot();
  temp.engine = detectEngine(temp.originalHTML);
  temp.session = await api.snapshot(true);
  if (temp.sequence !== host.current()?.sequence) throw Error('预览已切换，请重新打开');
  return temp;
}
export async function importSnapshot(doc, temp, include, blobs) {
  const rows = include ? temp.batch : temp.batch.slice(0, 1);
  const files = [];
  for (const entry of rows)
    files.push({ name: entry.name, paths: [entry.path], ...(await putContent(blobs, entry.originalHTML)) });
  const first = addVersion(doc, { title: '导入原件', note: '从当前试玩建立工程', source: temp.path }, files);
  for (const [i, entry] of rows.entries())
    if (entry.html !== entry.originalHTML) {
      doc.drafts.push({
        packageId: first.packages[i].id,
        at: now(),
        ...(await putContent(blobs, entry.html)),
      });
    }
  await archiveSession(doc, blobs, doc.current, temp.session);
}
export async function versionFiles(doc, temp, include, blobs, spec) {
  const files = [];
  const rows = include ? temp.batch : temp.batch.slice(0, 1);
  for (const [i, row] of rows.entries()) {
    const input = await putContent(blobs, row.originalHTML);
    const source =
      i === 0
        ? locate(doc, doc.current).item
        : doc.versions.flatMap((v) => v.packages).find((f) => f.sha256 === input.sha256);
    if (i === 0 && source.sha256 !== input.sha256) throw Error('工作副本与原件不一致，请重新打开');
    const inputFile =
      source ||
      addVersion(
        doc,
        { title: ('批量原件 · ' + row.name).slice(0, 120), unknown: true, source: row.path },
        [{ ...input, name: row.name, paths: [row.path] }],
        false,
      ).packages[0];
    files.push({
      name: row.name,
      paths: [row.path],
      spec: i === 0 ? spec : inputFile.spec,
      inputs: [inputFile.id],
      ...(await putContent(blobs, row.html)),
    });
  }
  return files;
}

export function createEditing(c, api) {
  const { host } = c;
  let timer,
    dirty = 0,
    pending = false,
    failed = false,
    lastSession = '';
  const ended = [];
  function schedule() {
    if (!c.bound) return;
    clearTimeout(timer);
    dirty++;
    c.state('等待暂存…');
    timer = setTimeout(() => c.run(() => flush(false), true), 900);
  }
  function beforeReload(session) {
    if (!c.bound) return;
    ended.push(structuredClone(session));
    schedule();
  }
  function tagSession(session) {
    if (c.bound)
      session.project = {
        id: c.ref.doc.id,
        packageId: c.bound,
        versionId: locate(c.ref.doc, c.bound).version.id,
      };
  }
  async function flush(final = false) {
    if (!c.bound || !c.ref || !host.current()) return;
    clearTimeout(timer);
    pending = true;
    try {
      const temp = await host.snapshot();
      const session = await api.snapshot(final);
      const stamp = dirty;
      const ref = c.ref,
        doc = structuredClone(ref.doc),
        blobs = new Map();
      const { item } = locate(doc, c.bound);
      const old = doc.drafts.find((d) => d.packageId === item.id);
      const snapshot = temp.changed ? await putContent(blobs, temp.html) : null;
      let changed = false;
      if ((snapshot?.sha256 || null) !== (old?.sha256 || null)) {
        doc.drafts = doc.drafts.filter((d) => d.packageId !== item.id);
        if (snapshot) doc.drafts.push({ packageId: item.id, at: now(), ...snapshot });
        changed = true;
      }
      const stored = ended.length;
      for (const s of ended.slice(0, stored))
        if (await archiveSession(doc, blobs, item.id, s)) changed = true;
      const key = session
        ? JSON.stringify([session.id, session.records.length, session.draft, session.records.at(-1)?.id])
        : '';
      if (key !== lastSession && (await archiveSession(doc, blobs, item.id, session))) changed = true;
      if (changed) {
        try {
          await commit(ref, doc, blobs);
        } catch (e) {
          c.unsaved = { ref, doc, blobs, session, html: temp.html, name: temp.name };
          throw e;
        }
      }
      c.unsaved = null;
      if (c.bound !== item.id || temp.sequence !== host.current()?.sequence)
        throw Error('切换中，草稿已保存到原包体');
      ended.splice(0, stored);
      lastSession = key;
      api.archived?.(session);
      host.saved(temp.html);
      if (stamp === dirty) {
        dirty = 0;
        clearTimeout(timer);
        c.refresh();
      } else schedule();
      failed = false;
    } catch (e) {
      failed = true;
      c.state('暂存失败 · ' + e.message, true);
      throw e;
    } finally {
      pending = false;
    }
  }
  function canLeave(confirmed = false) {
    if (host.packageBusy) throw Error('请等待包体操作完成');
    if (confirmed || !host.current()) return true;
    if (c.bound) return !host.multiple || confirm('尚未保存为版本的批量列表将被清空。继续切换？');
    return host.confirmLeave('进入工程');
  }
  async function unmount(confirmed = false) {
    if (!canLeave(confirmed)) throw new DOMException('取消', 'AbortError');
    api.cancelImport();
    if (c.bound && !confirmed) await flush(true);
    clearTimeout(timer);
    const prior = c.bound;
    c.bound = null;
    try {
      if (host.current()) await api.closeGame();
      if (host.current()) throw new DOMException('取消', 'AbortError');
    } catch (e) {
      c.bound = prior;
      throw e;
    }
    ended.length = 0;
    c.unsaved = null;
    dirty = 0;
    failed = false;
    lastSession = '';
  }
  async function launch(packageId, canOpen = () => true) {
    if (c.bound === packageId && host.current()) {
      c.dismiss();
      return;
    }
    const ref = c.ref;
    const source = await readPlayable(ref, ref.doc, packageId);
    if (!source) throw Error(stageLinkHint);
    const { version, item, bytes, stageId } = source;
    packageId = item.id;
    if (!canOpen()) return;
    if (stageId && c.bound === packageId && host.current()) {
      await host.restart(stageId);
      c.dismiss();
      return;
    }
    const draft = ref.doc.drafts.find((d) => d.packageId === packageId);
    const original = htmlText(bytes);
    const preview = draft ? await readContent(ref, draft) : bytes;
    const html = draft ? htmlText(preview) : original;
    if (draft && (isStageLink(item.name, html) || (stageId && !stagePreview(html, stageId).active)))
      throw Error(stageLinkHint);
    if (!/<[a-z][\s\S]*>/i.test(html)) throw Error('所选文件不是有效的 HTML');
    if (!canOpen()) return;
    await unmount();
    if (ref.doc.current !== packageId) {
      await commit(ref, { ...ref.doc, current: packageId });
    }
    c.selected = version.id;
    c.bound = packageId;
    c.refresh();
    try {
      await api.load(preview, item.name, {
        originalHTML: original,
        stageId,
        sourcePath: item.paths[0] || item.name,
        entry: item.name,
      });
      if (!host.current()) throw Error('试玩初始化失败，原件仍保存在工程中');
      c.versions.loaded();
      c.dismiss();
    } catch (e) {
      c.bound = null;
      c.refresh();
      throw e;
    }
  }
  window.addEventListener('beforeunload', (e) => {
    if (c.bound && (dirty || pending || failed || host.multiple || host.current()?.workspace.pending())) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  return { schedule, beforeReload, tagSession, flush, launch, unmount, canLeave };
}

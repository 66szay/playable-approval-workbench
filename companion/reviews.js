import { watch, readdirSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readManifest } from '../src/approval/review.js';
import { describeProposal } from '../src/approval/history-proposals.js';
import { reviewCard } from '../src/collaboration/review-card.js';
import { validate } from '../src/projects/model.js';
import { limits, textDecoder } from '../src/knowledge/zip.js';
import { bounded, canonical, check, clip, digest, fields, object, sha, limit, label, projectFile } from './common.js';

export const reviewKinds = [
  'review.approved',
  'review.changes',
  'review.proposals',
  'review.annotation',
  'review.history',
  'review.rewind',
];
const same = (a, b) => canonical(a) === canonical(b);
const trim = (s, n = 160) => clip(s, n).replace(/\s+/g, ' ').trim();
const pending = (p) => p?.status === 'pending' && typeof p === 'object';

function validateReport(report) {
  check(report.version === 1 && digest(report.html_sha256), '报告版本或原件 SHA-256 不正确');
  check(typeof report.time === 'string' && Number.isFinite(Date.parse(report.time)), '报告时间无效');
  const suggestions = report.history_proposals || [];
  check(Array.isArray(suggestions) && suggestions.every(pending), '历史修改必须标记为待确认');
  if (report.format === 'playable-workbench-history-proposals') {
    check(suggestions.length, '没有待确认建议');
    return ['review.proposals', '历史建议 · ' + suggestions.length + ' 项待确认'];
  }
  check(
    report.format === 'playable-workbench-approval' &&
      ['approved', 'changes-requested'].includes(report.decision),
    '未识别的审批类型',
  );
  const m = report.manifest;
  check(
    Array.isArray(m?.nodes) &&
      Array.isArray(m?.parameters) &&
      Array.isArray(report.runtime_nodes) &&
      Array.isArray(report.runtime_paths),
    '审批清单或运行时证据缺失',
  );
  for (const k of ['reviewer', 'scene_note', 'param_note'])
    check(typeof report[k] === 'string' && report[k].trim().length, '请保留审阅人和两项实测说明');
  const pass = report.decision === 'approved';
  if (pass) {
    const nodes = m.nodes.map((n) => (Number.isSafeInteger(n.id) ? n.id : label(n.id, 512))),
      keys = m.parameters.map((f) => label(f.path, 512)).sort();
    check(
      nodes.length &&
        keys.length &&
        new Set(nodes).size === nodes.length &&
        new Set(keys).size === keys.length &&
        same(nodes, report.runtime_nodes) &&
        same(keys, report.runtime_paths),
      '通过记录缺少匹配的运行时绑定',
      'INVALID_APPROVAL',
    );
  }
  return [
    pass ? 'review.approved' : 'review.changes',
    (pass ? '通过' : '退回') + ' · ' + trim(report.reviewer, 32) + ' · ' + trim(report.param_note, 100),
  ];
}

function summarizeRow(row) {
  const kind = {
    annotation: 'review.annotation',
    historyProposal: 'review.history',
    rewind: 'review.rewind',
  }[row.kind];
  check(reviewKinds.includes(kind), '未识别的审阅记录类型');
  return [
    kind,
    trim(row.text || row.note || row.proposal?.note || row.detail, 150) || (row.drawing ? '画笔批注' : '历史调整'),
  ];
}

function matchReport(store, report, hash) {
  const pkg = store.get('snapshot')?.packages?.find((p) => p.hash === hash);
  if (!pkg || !store.hasBlob(hash)) return false;
  if (report.manifest)
    check(same(readManifest(store.blob(hash)), report.manifest), '清单与导入原件不一致', 'INVALID_APPROVAL');
  return true;
}

// Exported JSON is evidence, never an execution request. File imports and
// browser submissions share a fingerprint, so an inbox copy cannot retrigger it.
export function receiveReview(store, data, source = 'workbench') {
  return ingestReview(store, data, source).events;
}

// Only the submitting page gets a receipt. A screenshot update, retry or
// duplicate of an inbox export must resolve to the original evidence id.
export function submitReview(store, data) {
  return receipt(store, ingestReview(store, data, 'workbench'));
}

function receipt(store, { events, reviewId }) {
  if (!reviewId) return { events };
  const { payload, ...event } = store.review(reviewId);
  return {
    events,
    reviewId,
    reviewCard: reviewCard({ ...event, content: payload.row || payload, hasImage: !!reviewImage(payload) }),
  };
}

function ingestReview(store, data, source) {
  check(object(data), '缺少审阅数据');
  check(data.submission !== 'draft', '未提交的草稿不能同步，请先提交审批。');
  const out = [];
  let reviewId;
  const add = (kind, title, hash, body, dedupe) => {
    const event = store.event({ kind, title, hash, payload: body, dedupe, source });
    if (event) out.push(event);
    return event?.id || store.findEvent(dedupe)?.id;
  };
  function note(sessionId, hash, row) {
    check(row?.submission !== 'draft', '未提交的草稿不能同步，请先提交批注。');
    check(
      digest(hash) &&
        typeof sessionId === 'string' &&
        sessionId.length > 0 &&
        typeof row?.id === 'string' &&
        row.id.length > 0,
      '缺少会话、记录编号或原件摘要',
    );
    const [kind, title] = summarizeRow(row);
    const key = 'note:' + sha(canonical([hash, sessionId, row.id]));
    const previous = store.findEvent(key);
    if (previous) {
      const before = store.review(previous.id).payload.row;
      const changed =
        (!before.screenshot && row.screenshot) || (before.supersededBy == null && row.supersededBy != null);
      if (changed) {
        const next = { ...before };
        if (row.screenshot) next.screenshot = row.screenshot;
        if (row.supersededBy != null) next.supersededBy = row.supersededBy;
        store.db
          .prepare('UPDATE events SET payload=? WHERE id=?')
          .run(JSON.stringify({ sessionId, row: next }), previous.id);
        add(
          'review.updated',
          row.supersededBy != null ? '批注已被回溯取代' : '批注已补充截图',
          hash,
          { eventId: previous.id, supersededBy: next.supersededBy },
          key + ':' + (row.supersededBy != null ? 'rewind' : 'image'),
        );
      }
      return previous.id;
    }
    return add(kind, title, hash, { sessionId, row }, key);
  }
  store.tx(() => {
    if (data.schemaVersion === 1 && Array.isArray(data.sessions)) {
      const session = data.sessions.find((s) => s?.id === data.activeSessionId);
      check(Array.isArray(session?.records), '未找到导出会话');
      for (const row of session.records) {
        if (row?.submission !== 'draft' && ['annotation', 'historyProposal', 'rewind'].includes(row?.kind))
          note(session.id, session.source?.sha256, row);
      }
    } else if (data.format === 'workbench-note' && data.version === 1) {
      reviewId = note(data.sessionId, data.hash, data.row);
    } else {
      const [kind, title] = validateReport(data);
      const hash = data.html_sha256;
      matchReport(store, data, hash);
      const key = 'report:' + sha(canonical(data));
      reviewId = store.db.prepare('SELECT event_id FROM review_fingerprints WHERE fingerprint=?')
        .get(key)?.event_id || add(kind, title, hash, data, key);
    }
    if (out.some((e) => reviewKinds.includes(e.kind))) store.set('reviewRevision', out.at(-1).seq);
  });
  return { events: out, reviewId };
}

export function listReviews(store, input) {
  fields(input, ['beforeSeq', 'limit', 'read']);
  const { beforeSeq, limit = 100, read } = input;
  check((beforeSeq === undefined || bounded(beforeSeq, 1, Number.MAX_SAFE_INTEGER)) &&
    bounded(limit, 1, 200) && (read === undefined || typeof read === 'boolean'), '审阅记录分页参数无效');
  const { events } = store.list({ beforeSeq, limit: limit + 1, kinds: reviewKinds, read, newest: true, workbench: true });
  const hasMore = events.length > limit;
  if (hasMore) events.pop();
  return { events, hasMore };
}

// Full text is available to the paired editor even when the evidence projection
// has to be shortened for the model. Identity, verdict, frame and image stay fixed.
function editable({ kind, readAt, payload }) {
  if (readAt || payload.row?.supersededBy != null) return null;
  switch (kind) {
    case 'review.annotation':
      return { text: payload.row.text || '' };
    case 'review.history':
      return { note: payload.row.note || '' };
    case 'review.proposals':
      return { notes: payload.history_proposals.map((p) => p.note || '') };
    case 'review.approved':
    case 'review.changes':
      return { reviewer: payload.reviewer, scene_note: payload.scene_note, param_note: payload.param_note };
    default:
      return null;
  }
}

export function editorReview(store, id) {
  const event = store.review(id);
  return { ...projectReview(store, event).review, editable: editable(event) };
}

function noteText(value, optional = false, max = 12000) {
  check(typeof value === 'string' && value.length <= max && (optional || value.trim()),
    '请填写有效的审阅内容，最多 ' + max + ' 字。');
  return value.trim();
}

function revise(event, changes) {
  const { payload, kind } = event;
  const original = editable(event);
  check(original, '这条记录已被取代或不支持修改。', 'REVIEW_LOCKED', 409);
  fields(changes, Object.keys(original));
  check(Object.keys(changes).length, '请填写要修改的内容。');
  const row = payload.row;
  if (kind === 'review.annotation') {
    row.text = noteText(changes.text, !!row.drawing);
  } else if (kind === 'review.history') {
    row.note = noteText(changes.note, row.transforms?.length || row.parameters?.length);
    row.text = '待确认 · ' + describeProposal({ targets: [], transforms: [], parameters: [], ...row });
  } else if (kind === 'review.proposals') {
    const items = payload.history_proposals;
    check(Array.isArray(changes.notes) && changes.notes.length === items.length, '建议条数与原记录不符。');
    for (const [i, p] of items.entries()) {
      if (changes.notes[i] !== original.notes[i])
        p.note = noteText(changes.notes[i], p.transforms?.length || p.parameters?.length);
    }
  } else {
    for (const [key, value] of Object.entries(changes)) {
      if (original[key] !== value) payload[key] = noteText(value, false, key === 'reviewer' ? 80 : 12000);
    }
  }
  check(!same(original, editable(event)), '审阅内容未改变。');
  return row ? summarizeRow(row)[1] : validateReport(payload)[1];
}

export function editReview(store, data) {
  fields(data, ['id', 'revision', 'changes']);
  const { id, revision, changes } = data;
  check(typeof id === 'string' && Number.isSafeInteger(revision) && revision >= 0, '缺少记录编号或修订版本。');
  return store.tx(() => {
    const event = store.review(id);
    check(!event.readAt, 'Agent 已读取这条记录，请另行补充意见。', 'REVIEW_READ', 409);
    check(event.revision === revision, '记录已修改，请重新打开后编辑。', 'STALE_REVIEW', 409);
    for (const batch of store.sendingReviews)
      check(!batch.some((r) => r.id === id), '记录正在发送给 Agent，请稍后再试。', 'REVIEW_BUSY', 409);
    const title = revise(event, changes);
    const payload = JSON.stringify(event.payload);
    check(Buffer.byteLength(payload) <= limit.report, '修改后记录过大，请精简内容。', 'LIMIT', 413);
    if (!event.payload.row) {
      // Both the original exported report and any later edited copies resolve
      // to the same event. Reimporting a stale archive never reverts the edit.
      const key = 'report:' + sha(canonical(event.payload));
      const other = store.findEvent(key)?.id || store.db
        .prepare('SELECT event_id FROM review_fingerprints WHERE fingerprint=?').get(key)?.event_id;
      check(!other || other === id, '这份审批已存在，请检查重复记录。', 'DUPLICATE_REVIEW', 409);
      if (!other) store.db.prepare('INSERT INTO review_fingerprints VALUES(?,?)').run(key, id);
    }
    store.db.prepare('UPDATE events SET title=?, payload=? WHERE id=?').run(title, payload, id);
    store.db.prepare(`INSERT INTO review_state(event_id,revision) VALUES(?,?)
      ON CONFLICT(event_id) DO UPDATE SET revision=excluded.revision`).run(id, revision + 1);
    const update = store.event({
      kind: 'review.updated', title: '已修改审阅内容', source: 'workbench', hash: event.hash,
      payload: { eventId: id, revision: revision + 1 },
    });
    store.set('reviewRevision', update.seq);
    return receipt(store, { events: [update], reviewId: id });
  });
}

export function reviewImage(payload) {
  const image = payload.preview_reference?.image || payload.row?.screenshot?.dataUrl;
  return typeof image === 'string' &&
    image.length <= 1600000 &&
    /^data:image\/(jpeg|png|webp);base64,[\w+/]+=*$/.test(image)
    ? image
    : undefined;
}

// Coordinates only. The source bitmap never enters the JSON evidence sent to
// the model, and the client cannot replace it when drawing numbered boxes.
function screenshotMetadata(shot) {
  if (!shot) return;
  const { width, height, canvasRect, viewport } = shot;
  return {
    scope: shot.scope === 'canvas-with-viewport-ink' ? shot.scope : 'canvas',
    width: Number.isFinite(width) ? width : undefined,
    height: Number.isFinite(height) ? height : undefined,
    canvasRect: canvasRect && [canvasRect.x, canvasRect.y, canvasRect.w, canvasRect.h].every(Number.isFinite)
      ? { x: canvasRect.x, y: canvasRect.y, w: canvasRect.w, h: canvasRect.h }
      : undefined,
    viewport: viewport && [viewport.width, viewport.height].every(Number.isFinite)
      ? { width: viewport.width, height: viewport.height }
      : undefined,
  };
}

export function reviewScreenshot(store, id) {
  const { payload, ...event } = store.review(id);
  const image = reviewImage(payload);
  check(image, '没有可用截图');
  const { targets } = reviewCard({ ...event, content: payload.row || payload, hasImage: true });
  return { image, sourceHash: sha(image), targets };
}

export function compactReview(review) {
  const { content } = review;
  const card = reviewCard(review);
  return {
    ...review,
    content: {
      truncated: true,
      ...(card.stage && { stage: card.stage }),
      summary: review.title,
      sessionId: clip(content.sessionId, 128) || undefined,
      id: clip(content.id, 128) || undefined,
      scene_note: clip(content.scene_note, 4000),
      param_note: clip(content.param_note, 4000),
      text: clip(content.text, 4000) || (review.kind === 'review.proposals' ? card.text : ''),
      marked: card.marked,
      targets: card.targets,
      screenshot: content.screenshot,
      recordedFrame: card.recordedFrame,
      frame: card.frame,
      elapsedMs: card.elapsedMs,
      supersededBy: card.supersededBy,
    },
  };
}

// This projection stays text-only. Chat attaches the separate image inputs in
// citation order. MCP retrieval alone never transmits the underlying raster.
export function reviewDetail(store, eventId, expectedSha256) {
  return reviewWithImage(store, eventId, expectedSha256).review;
}

export function reviewWithImage(store, eventId, expectedSha256) {
  return projectReview(store, store.review(eventId), expectedSha256);
}

function projectReview(store, { payload, ...event }, expectedSha256) {
  if (expectedSha256) check(expectedSha256 === event.hash, '指定原件与此记录不一致', 'HASH_MISMATCH', 409);
  const bound = !!event.hash && matchReport(store, payload, event.hash);
  const row = payload.row;
  const content = row
    ? {
        sessionId: payload.sessionId,
        id: row.id,
        ...(typeof row.stage?.name === 'string' && {
          stage: { id: clip(row.stage.id, 48), name: clip(row.stage.name, 48) },
        }),
        text: clip(row.text, 12000),
        frame: row.frame,
        recordedFrame: row.recordedFrame,
        elapsedMs: row.elapsedMs,
        viewport: row.viewport,
        screenshot: screenshotMetadata(row.screenshot),
        target: row.target,
        targets: row.targets,
        proposal:
          row.kind === 'historyProposal'
            ? { status: row.status, parameters: row.parameters, transforms: row.transforms, note: row.note }
            : undefined,
        drawing: row.drawing,
        supersededBy: row.supersededBy,
      }
    : payload.format
      ? {
          format: payload.format,
          decision: payload.decision,
          time: payload.time,
          reviewer: payload.reviewer,
          scene_note: payload.scene_note,
          param_note: payload.param_note,
          runtime_nodes: payload.runtime_nodes,
          runtime_paths: payload.runtime_paths,
          history_proposals: payload.history_proposals,
          manifest: payload.manifest,
          preview_reference: payload.preview_reference && { ...payload.preview_reference, image: undefined },
        }
      : payload;
  const image = reviewImage(payload);
  const review = { ...event, bound, hasImage: !!image, content };
  const detail = JSON.stringify(content);
  let result = detail.length < 96000 ? review : compactReview(review);
  // Imported manifests and custom object properties can themselves contain
  // image data. Neither a text citation nor wb_review_get opts into sharing it.
  if (/data:image\//i.test(detail))
    result = JSON.parse(JSON.stringify(result).replace(/data:image\/[a-z\d+.-]+;base64,[\w+/]+=*/gi, '[本机图片]'));
  return { review: result, image };
}

// Offline annotations and restored backups can predate the service. Read only
// evidence referenced by this project's validated manifest. The same dedupe
// keys cover direct reports, inbox exports and these immutable objects.
function archivedReviews(store, onNew, onWarning) {
  const { root, workbenchId } = store.project;
  let stamp, pending = [];
  return () => {
    const path = projectFile(root, '.workbench/project.json');
    const stat = lstatSync(path);
    const key = [stat.mtimeMs, stat.ctimeMs, stat.size].join('/');
    if (stamp !== key) {
      check(stat.isFile() && stat.size <= limits.manifest, '工程清单无效或过大');
      const doc = validate(JSON.parse(textDecoder.decode(readFileSync(path))));
      check(doc.id === workbenchId, '当前目录的工程标识已改变，请重新打开工程。');
      pending = doc.records.filter((r) =>
        ['review', 'session', 'changes', 'approval', 'proposals'].includes(r.kind) &&
        !store.get('archived:' + r.sha256));
      stamp = key;
    }
    let budget = limit.report;
    for (let count = 0; count < 12 && budget > 0 && pending.length; count++) {
      const record = pending.shift();
      try {
        check(record.size <= limit.report, '文件超过 12 MB，请精简后再导入');
        const file = projectFile(root, '.workbench/objects/' + record.sha256);
        const stat = lstatSync(file);
        check(stat.isFile() && stat.size === record.size, '归档记录大小不符');
        budget -= record.size;
        const raw = readFileSync(file);
        check(sha(raw) === record.sha256, '归档记录校验失败');
        const data = JSON.parse(textDecoder.decode(raw));
        const session = data.sessions?.find((s) => s.id === data.activeSessionId);
        if (['review', 'session'].includes(record.kind)) {
          check(session && data.schemaVersion === 1, '归档会话无效');
          // The project records the original even when the session reviewed
          // a saved draft. Keep live and restored notes on that same original.
          if (record.kind === 'session') session.source = { ...session.source, sha256: record.subject };
          else check([record.subject, record.preview?.sha256].includes(session.source?.sha256), '审阅原件不匹配');
        } else {
          check(data.html_sha256 === record.subject && !data.sessions &&
            ['playable-workbench-approval', 'playable-workbench-history-proposals'].includes(data.format),
            '审批原件不匹配');
        }
        const events = receiveReview(store, data, 'inbox');
        store.set('archived:' + record.sha256, true);
        if (events.length) onNew(events);
      } catch (error) {
        onWarning(record.name + ' · ' + clip(error.message, 180));
      }
    }
    return !!pending.length;
  };
}

export function watchInbox(store, onNew, onWarning, { interval = 1700 } = {}) {
  const folder = store.project.inbox;
  const archive = store.project.workbenchId && archivedReviews(store, onNew, onWarning);
  const seen = new Map();
  let next,
    watcher,
    closed = false,
    active = false;
  const scan = () => {
    if (closed || active) return;
    active = true;
    try {
      check(!lstatSync(folder).isSymbolicLink(), '收件目录已变为链接，已暂停读取');
      const files = readdirSync(folder, { withFileTypes: true }).filter(
        (f) => f.isFile() && /\.json$/i.test(f.name),
      );
      const names = new Set(files.map((f) => f.name));
      for (const key of seen.keys()) if (!names.has(key)) seen.delete(key);
      let pending = archive?.() || false;
      for (const file of files) {
        const path = join(folder, file.name);
        try {
          const stat = lstatSync(path);
          if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) continue;
          const key = stat.size + ':' + stat.mtimeMs + ':' + stat.ctimeMs;
          const item = seen.get(file.name);
          if (item?.key !== key) {
            seen.set(file.name, { key, first: Date.now() });
            pending = true;
            continue;
          }
          if (item.done) continue;
          if (Date.now() - item.first < 115) {
            pending = true;
            continue;
          }
          check(stat.size <= limit.report, '文件超过 12 MB，需精简后再导入');
          const data = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
          const recognized =
            ['playable-workbench-approval', 'playable-workbench-history-proposals'].includes(data?.format) ||
            (data?.schemaVersion === 1 && Array.isArray(data.sessions));
          if (recognized) {
            const events = receiveReview(store, data, 'inbox');
            if (events.length) onNew(events);
          }
          item.done = true;
        } catch (error) {
          const item = seen.get(file.name);
          if (item) {
            item.tries = (item.tries || 0) + 1;
            if (item.tries < 3) {
              pending = true;
              continue;
            }
            item.done = true;
          }
          if (error.code !== 'ENOENT') onWarning(file.name + ' · ' + clip(error.message, 180));
        }
      }
      if (pending) schedule();
    } catch (e) {
      onWarning('收件目录读取失败 · ' + e.message);
    } finally {
      active = false;
    }
  };
  const schedule = () => {
    clearTimeout(next);
    next = setTimeout(scan, 180);
    next.unref();
  };
  const timer = setInterval(scan, interval);
  timer.unref();
  try {
    watcher = watch(folder, { persistent: false }, schedule);
    watcher.on('error', () => watcher.close());
  } catch {}
  scan();
  return () => {
    closed = true;
    clearInterval(timer);
    clearTimeout(next);
    watcher?.close();
  };
}

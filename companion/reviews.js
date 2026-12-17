import { watch, readdirSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readManifest } from '../src/approval/review.js';
import { canonical, check, clip, digest, object, sha, limit, label } from './common.js';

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
    trim(row.text || row.proposal?.note || row.detail, 150) || (row.drawing ? '画笔批注' : '历史调整'),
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
  check(object(data), '缺少审阅数据');
  const out = [];
  const add = (kind, title, hash, body, dedupe) => {
    const event = store.event({ kind, title, hash, payload: body, dedupe, source });
    if (event) out.push(event);
  };
  function note(sessionId, hash, row) {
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
    } else add(kind, title, hash, { sessionId, row }, key);
  }
  store.tx(() => {
    if (data.schemaVersion === 1 && Array.isArray(data.sessions)) {
      const session = data.sessions.find((s) => s?.id === data.activeSessionId);
      check(Array.isArray(session?.records), '未找到导出会话');
      for (const row of session.records) {
        if (['annotation', 'historyProposal', 'rewind'].includes(row?.kind))
          note(session.id, session.source?.sha256, row);
      }
    } else if (data.format === 'workbench-note' && data.version === 1) {
      note(data.sessionId, data.hash, data.row);
    } else {
      const [kind, title] = validateReport(data);
      const hash = data.html_sha256;
      matchReport(store, data, hash);
      add(kind, title, hash, data, 'report:' + sha(canonical(data)));
    }
    if (out.some((e) => reviewKinds.includes(e.kind))) store.set('reviewRevision', out.at(-1).seq);
  });
  return out;
}

// Keep images in local evidence. Only explicit user attachment can make them
// model inputs. Prevent HTML templates, paths and long event logs entering chat.
export function reviewDetail(store, eventId, expectedSha256) {
  const { payload, ...event } = store.review(eventId);
  if (expectedSha256) check(expectedSha256 === event.hash, '指定原件与此记录不一致', 'HASH_MISMATCH', 409);
  const bound = !!event.hash && matchReport(store, payload, event.hash);
  const row = payload.row;
  const attachment = payload.preview_reference?.image || row?.screenshot?.dataUrl;
  const content = row
    ? {
        sessionId: payload.sessionId,
        id: row.id,
        text: clip(row.text, 12000),
        frame: row.frame,
        recordedFrame: row.recordedFrame,
        elapsedMs: row.elapsedMs,
        viewport: row.viewport,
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
  const detail = JSON.stringify(content);
  return {
    ...event,
    bound,
    hasImage: !!attachment,
    content:
      detail.length < 96000
        ? content
        : {
            truncated: true,
            summary: event.title,
            scene_note: clip(payload.scene_note, 4000),
            param_note: clip(payload.param_note, 4000),
            text: clip(row?.text, 4000),
            recordedFrame: row?.recordedFrame,
            supersededBy: row?.supersededBy,
          },
  };
}

export function watchInbox(store, onNew, onWarning, { interval = 1700 } = {}) {
  const folder = store.project.inbox;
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
      let pending = false;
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

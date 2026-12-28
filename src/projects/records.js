import { uid } from '../host/bridge.js';
import { putContent, locate, now } from './model.js';
import { exportBundle } from '../review/format.js';

export const recordTypes = {
  review: '审阅记录',
  approval: '技术审批',
  changes: '退回记录',
  proposals: '调整建议',
  params: '参数方案',
  material: '材质方案',
  evidence: '验收附件',
  session: '审阅会话',
};
export function classifyReport(report) {
  if (report?.format === 'playable-workbench-approval') {
    if (report.decision === 'approved') return 'approval';
    if (report.decision === 'changes-requested') return 'changes';
  }
  if (report?.format === 'playable-workbench-history-proposals') return 'proposals';
  if (Array.isArray(report?.sessions)) return 'review';
  if (report?.format === 'html-shell-profile') return 'params';
  return 'evidence';
}
export function recordSubject(report) {
  const session = report?.sessions?.find?.((s) => s?.id === report.activeSessionId);
  return report?.html_sha256 || session?.source?.sha256 || report?.source?.sha256 || '';
}
export function recordLabel(report, name) {
  const session = report?.sessions?.find?.((s) => s?.id === report.activeSessionId);
  if (Array.isArray(session?.records)) {
    const lines = session.records.filter((r) => r?.text && r.kind !== 'load').map((r) => r.text);
    return String(lines.at(-1) || session.draft || name).slice(0, 190);
  }
  return (
    [report?.reviewer, report?.scene_note, report?.param_note].filter(Boolean).join(' · ').slice(0, 190) ||
    name
  );
}
export async function appendRecord(doc, blobs, packageId, kind, name, report, raw = null, sessionId = null) {
  const { item, version } = locate(doc, packageId);
  const digest = recordSubject(report);
  const draft = doc.drafts.find((d) => d.packageId === packageId);
  const previous = doc.records.find(
    (r) => r.packageId === packageId && r.preview?.sha256 === digest,
  )?.preview;
  const preview =
    kind === 'session'
      ? draft
      : kind === 'review' && digest !== item.sha256
        ? digest === draft?.sha256
          ? draft
          : previous
        : null;
  if (['changes', 'approval', 'proposals'].includes(kind) && digest !== item.sha256)
    throw Error('仅可关联完全匹配原件指纹的审批记录');
  if (digest && digest !== item.sha256 && !preview && kind !== 'session')
    throw Error('记录的文件指纹与所选原件不一致，请核对来源版本');
  const old =
    kind === 'session'
      ? doc.records.find(
          (r) => r.sessionId === sessionId && r.packageId === packageId && r.kind === 'session',
        )
      : null;
  const payload = await putContent(blobs, raw || JSON.stringify(report, null, 2));
  if (old && old.sha256 === payload.sha256 && old.preview?.sha256 === preview?.sha256) return false;
  if (
    !old &&
    doc.records.some((r) => r.kind === kind && r.packageId === packageId && r.sha256 === payload.sha256)
  )
    return false;
  const record = {
    id: old?.id || uid(),
    kind,
    name,
    at: now(),
    subject: item.sha256,
    versionId: version.id,
    packageId,
    label: recordLabel(report, name),
    ...(sessionId ? { sessionId } : {}),
    ...(preview ? { preview: { sha256: preview.sha256, size: preview.size } } : {}),
    ...payload,
  };
  if (old) doc.records[doc.records.indexOf(old)] = record;
  else doc.records.push(record);
  return true;
}
export async function archiveSession(doc, blobs, packageId, session) {
  // Keep pending notes out of the project inbox, including for older services.
  if (session?.records.some((r) => r.submission === 'draft'))
    session = { ...session, records: session.records.filter((r) => r.submission !== 'draft') };
  if (
    !session ||
    (!session.draft && !session.records.some((r) => !['load', 'pause', 'resume'].includes(r.kind)))
  )
    return false;
  const bundle = exportBundle(session);
  bundle.exportedAt = session.records.at(-1)?.at || session.startedAt;
  return appendRecord(
    doc,
    blobs,
    packageId,
    'session',
    '审阅会话-' + session.id.slice(0, 8) + '.json',
    bundle,
    null,
    session.id,
  );
}

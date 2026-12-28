import { iso, finite } from '../host/values.js';
import { fields, axes, sameVectors } from '../editor/vectors.js';
import { limits } from './metrics.js';

const fmtTime = (value) => {
  if (!finite(value)) return '—';
  const s = Math.max(0, value) / 1000;
  return (
    Math.floor(s / 60)
      .toString()
      .padStart(2, '0') +
    ':' +
    (s % 60).toFixed(1).padStart(4, '0')
  );
};
const shortTime = (value) =>
  new Date(value).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
const kindLabel = {
  annotation: '批注',
  transform: '变换',
  lens: '镜头',
  visibility: '显隐',
  undo: '撤销',
  pause: '暂停',
  resume: '继续',
  rewind: '回溯',
  historyProposal: '待确认',
  error: '错误',
  load: '载入',
};
export const recordLabel = (row) => (row.objectNote ? '对象批注' : kindLabel[row.kind] || row.kind);
function formatEdit(row) {
  const changes = [];
  for (const [key, title] of Object.entries(fields))
    for (let i = 0; i < 3; i++) {
      if (row.before[key][i] !== row.after[key][i])
        changes.push(
          title +
            ' ' +
            axes[i] +
            ' ' +
            Number(row.before[key][i].toFixed(4)) +
            ' → ' +
            Number(row.after[key][i].toFixed(4)),
        );
    }
  return changes.join('，') || '数值相同';
}
function eventDetail(row) {
  if (row.detail == null || row.detail === '') return row.name || row.kind;
  return (
    (row.name || row.kind) +
    ' · ' +
    (typeof row.detail === 'string' ? row.detail : JSON.stringify(row.detail))
  );
}
function describe(row) {
  if (row.kind === 'annotation')
    return [row.text, row.drawing ? '画笔标记（' + row.drawing.strokes.length + ' 笔）' : '']
      .filter(Boolean)
      .join(' · ');
  if (row.text) return row.text;
  if (row.kind === 'transform' || row.kind === 'undo') {
    const first = row.changes?.find((change) => !sameVectors(change.before, change.after));
    return first
      ? row.changes.length + ' 个对象 · ' + first.target.name + ' ' + formatEdit(first)
      : formatEdit(row);
  }
  return kindLabel[row.kind] || row.name || row.kind;
}
function exportBundle(session) {
  return {
    schemaVersion: 1,
    exportedAt: iso(),
    activeSessionId: session.id,
    units: { elapsedMs: 'ms', rotation: 'degrees', bounds: 'iframe CSS pixels', transforms: 'local' },
    limits: {
      eventsPerSession: limits.events,
      recentPerformanceSamples: limits.metrics,
      performanceBuckets: limits.buckets,
      canvasSnapshotsAcrossSessions: limits.screenshots,
    },
    sessions: [session],
  };
}
function makeSummary(s) {
  if (!s) return '';
  const lines = [
    '试玩审阅摘要',
    '输入 HTML · ' + s.source.name,
    ...(s.stage ? ['起始阶段 · ' + s.stage.name + ' (' + s.stage.id + ')'] : []),
    '会话 · ' + s.id + ' · ' + s.startedAt,
    '运行适配器 · ' + (s.adapter || '未知'),
  ];
  if (s.source.sha256) lines.push('源文件 SHA-256 · ' + s.source.sha256);
  for (const r of s.records) {
    if (r.submission === 'draft') continue;
    if (!['annotation', 'historyProposal', 'transform', 'lens', 'visibility', 'undo'].includes(r.kind))
      continue;
    const context = [
      fmtTime(r.elapsedMs),
      r.recordedFrame ? '录制帧 ' + r.recordedFrame : '',
      r.frame == null ? '' : '帧 ' + r.frame,
      r.target?.path || '当前画面',
    ]
      .filter(Boolean)
      .join(' · ');
    lines.push('', recordLabel(r) + ' [' + context + '] ' + describe(r));
    if (r.targets) lines.push('关联对象 ' + r.targets.map((t) => t.path || t.name).join('、'));
    if (r.changes)
      for (const change of r.changes)
        lines.push((change.target.path || change.target.name) + ' · ' + formatEdit(change));
    if (r.target?.transform && !r.objectNote) lines.push('局部变换 ' + JSON.stringify(r.target.transform));
    if (r.target && (r.target.history || r.objectNote)) {
      for (const t of r.targets || [r.target]) {
        if (t.history) {
          const source =
            t.history.source === 'hierarchy'
              ? '历史层级'
              : t.history.source === 'state-hit'
                ? '状态重绘'
                : t.history.source === 'replayed-hit'
                  ? '场景重演'
                  : '记录范围近似命中';
          lines.push('历史对象 ' + t.name + ' · ' + source);
        } else lines.push('现场对象 ' + t.name);
        if (r.objectNote && t.transform) lines.push('局部变换 ' + JSON.stringify(t.transform));
        if (t.bounds) lines.push('屏幕范围 ' + JSON.stringify(t.bounds));
        if (t.worldPosition) lines.push('世界位置 ' + JSON.stringify(t.worldPosition));
        if (t.reviewState) lines.push('公开状态 ' + JSON.stringify(t.reviewState));
      }
    }
    if (r.screenshot) lines.push('附画布截图，见导出 JSON 中 ID 为 ' + r.id + ' 的批注');
  }
  const last = s.performance.at(-1);
  const overall = s.performanceHistory?.overall;
  if (overall?.fps)
    lines.push(
      '',
      '整局 FPS · 最低 ' +
        overall.fps.min +
        ' / 采样均值 ' +
        overall.fps.mean.toFixed(1) +
        ' / 最高 ' +
        overall.fps.max,
    );
  if (overall?.drawCalls) lines.push('整局 Draw calls 峰值 · ' + overall.drawCalls.max);
  if (last)
    lines.push(
      '',
      '最近性能样本 · ' +
        fmtTime(last.elapsedMs) +
        ' · FPS ' +
        (last.fps ?? '—') +
        ' · Draw calls ' +
        (last.drawCalls ?? '—') +
        ' · ' +
        (last.source || '未知来源'),
    );
  if (s.events.length) {
    lines.push('', '最近运行事件');
    for (const event of s.events.slice(-8))
      lines.push('[' + fmtTime(event.elapsedMs) + '] ' + eventDetail(event));
  }
  if (s.draft) lines.push('', '未提交草稿 · ' + s.draft);
  return lines.join('\n');
}

export { fmtTime, shortTime, kindLabel, describe, eventDetail, exportBundle, makeSummary, formatEdit };

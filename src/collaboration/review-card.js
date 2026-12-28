// The draft and saved history share one projection. The original image and
// complete evidence stay in the project's event store under this id.
function short(value, limit) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

const number = (value) => (Number.isFinite(value) ? value : undefined);

// Runtime bounds and the capture rect use iframe CSS pixels even when the
// stored JPEG has a different density. Brush composites already include the
// surrounding viewport, including any letterboxing around the game canvas.
function normalizedBox(bounds, rect) {
  if (!bounds || !rect) return null;
  const { x, y, w, h } = rect;
  if (![x, y, w, h, bounds.x, bounds.y, bounds.w, bounds.h].every(Number.isFinite) || w <= 0 || h <= 0)
    return null;
  const left = Math.max(x, bounds.x);
  const top = Math.max(y, bounds.y);
  const right = Math.min(x + w, bounds.x + bounds.w);
  const bottom = Math.min(y + h, bounds.y + bounds.h);
  if (right <= left || bottom <= top) return null;
  return { x: (left - x) / w, y: (top - y) / h, w: (right - left) / w, h: (bottom - top) / h };
}

export function reviewBoxes(content) {
  const capture = content.screenshot;
  const viewport = capture?.viewport || content.viewport || content.preview_reference?.viewport;
  const rect = capture?.canvasRect && capture.scope !== 'canvas-with-viewport-ink'
    ? capture.canvasRect
    : { x: 0, y: 0, w: viewport?.width, h: viewport?.height };
  const rows = Array.isArray(content.targets) && content.targets.length ? content.targets : [content.target];
  return rows
    .filter((target) => target && typeof target === 'object')
    .map((target) => {
      const path = short(target.path, 160);
      const name = short(target.name, 80) || short(target.id, 80) || path || '所选对象';
      const box = content.truncated
        ? normalizedBox(target.box, { x: 0, y: 0, w: 1, h: 1 })
        : normalizedBox(target.bounds, rect);
      return { name, path, box };
    });
}

export const reviewTargets = reviewBoxes;

export function numberReviews(cards) {
  let next = 1;
  return cards.map((card) => ({
    ...card,
    numbers: Array.from({ length: card.targets.length || 1 }, () => next++),
  }));
}

export function reviewCard({ id, kind, title, hash, content, hasImage, readAt, revision }, version) {
  const reference = content.preview_reference;
  const proposals =
    kind === 'review.proposals' && Array.isArray(content.history_proposals)
      ? content.history_proposals
      : [];
  const targets = proposals.length
    ? proposals.flatMap((item) => {
        const rows = reviewBoxes(item);
        return Number.isFinite(item.recordedFrame) && item.recordedFrame === reference?.recorded_frame
          ? rows
          : rows.map((target) => ({ ...target, box: null }));
      })
    : reviewBoxes(content);
  const notes = [
    short(content.scene_note, 260),
    short(content.param_note, 260),
    ...proposals.slice(0, 8).map((item) => short(item.note, 260)),
  ].filter(Boolean);
  return {
    id,
    kind,
    title,
    hash,
    ...(Number.isInteger(revision) && { revision, readAt: readAt || null }),
    scope: targets.length ? 'object' : 'general',
    ...(short(content.stage?.name, 48) && {
      stage: { id: short(content.stage.id, 48), name: short(content.stage.name, 48) },
    }),
    targets,
    text: short(content.text || notes.join('\n'), 540) || title,
    recordedFrame: number(content.recordedFrame ?? reference?.recorded_frame),
    frame: number(content.frame ?? reference?.runtime_frame),
    elapsedMs: number(content.elapsedMs ?? reference?.elapsed_ms),
    hasImage: !!hasImage,
    marked: !!(content.drawing || content.marked),
    supersededBy: number(content.supersededBy),
    version: typeof version === 'string' && /^v\d{1,10}$/i.test(version) ? version : undefined,
  };
}

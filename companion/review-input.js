import { check, object, sha } from './common.js';
import { reviewKinds, reviewWithImage } from './reviews.js';
import { numberReviews, reviewCard } from '../src/collaboration/review-card.js';
import { rasterSize } from './image-size.js';

function validateOverlay(card, original, size, overlay) {
  check(overlay.sourceHash === sha(original), '标注底图与批注截图不一致，请刷新后重试');
  const { image, boxed } = overlay;
  const visible = card.numbers.filter((n, i) => card.targets[i]?.box);
  check(
    Array.isArray(boxed) && boxed.length && boxed.length <= visible.length &&
      boxed.every((n, i) => visible.includes(n) && (!i || n > boxed[i - 1])),
    '截图标号与所选对象不匹配',
  );
  const { width, height } = rasterSize(image);
  // A smaller JPEG may be necessary to meet the attachment limit. Preserve
  // the same viewport, allowing one pixel for rounding during resampling.
  check(Math.abs(width * size.height - height * size.width) <= size.width + size.height,
    '标注图与原截图的宽高比不一致');
}

export function prepareReviews(store, ids, versions, overlays = []) {
  check(
    Array.isArray(ids) && ids.length <= 6 && ids.every((i) => typeof i === 'string') &&
      new Set(ids).size === ids.length,
    '一次最多引用六条不同的记录',
  );
  check(Array.isArray(overlays) && overlays.length <= ids.length, '批注截图数量不正确');
  const byId = new Map();
  for (const item of overlays) {
    check(object(item) && ids.includes(item.id) && !byId.has(item.id), '批注截图未被引用或重复');
    byId.set(item.id, item);
  }
  const records = ids.map((id) => reviewWithImage(store, id));
  const reviews = records.map((r) => r.review);
  const cards = numberReviews(reviews.map((r) => reviewCard(r, versions?.[r.id])));
  const sources = new Set(records.map((r) => r.image));
  const images = [];
  for (const [i, card] of cards.entries()) {
    check(reviewKinds.includes(card.kind), '仅可引用审批与批注记录');
    const original = records[i].image;
    const overlay = byId.get(card.id);
    check(!overlay || original, '没有原截图的批注无法添加标注图');
    if (original) {
      const size = rasterSize(original);
      if (overlay) {
        check(!sources.has(overlay.image), '标注图重复或与未标注的原图相同');
        validateOverlay(card, original, size, overlay);
        sources.add(overlay.image);
      }
      images.push({ type: 'image', url: overlay?.image || original });
      card.imageIndex = images.length;
    }
    card.boxed = overlay?.boxed || [];
    reviews[i].numbers = card.numbers;
    reviews[i].imageIndex = card.imageIndex;
    reviews[i].boxed = card.boxed;
  }
  return { reviews, cards, images };
}

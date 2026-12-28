import { validAttachment } from '../runtime/picture.js';
import { checksum, locate, versionSummary } from './model.js';
import { checkedThumbnail, thumbnail } from './thumbnails.js';

// A Fork can share content with its parent. Prefer the open package, then the
// latest matching version, just as opening a preview card does.
export function versionInfo(doc, playing, hash) {
  if (!doc?.current) return null;
  let { item, version } = locate(doc, playing || doc.current);
  if (hash !== undefined && item.sha256 !== hash) {
    version = doc.versions.findLast((v) => v.packages.some((p) => p.sha256 === hash));
    if (!version) return null;
    item = version.packages.find((p) => p.sha256 === hash);
  }
  return {
    projectId: doc.id,
    versionId: version.id,
    packageId: item.id,
    hash: item.sha256,
    seq: version.seq,
    title: version.title,
    summary: versionSummary(doc, version),
    thumbnail: doc.thumbnails?.[item.sha256] || '',
    current: doc.current === item.id,
    latest: doc.versions.at(-1) === version,
    playing: playing === item.id,
  };
}

async function previewImage(host) {
  // The timeline also captures DOM playables. An object diagram is not a frame.
  const key = document.querySelector('#timeline-keys .tl-key:last-child');
  const preview = key?.querySelector('canvas[data-serial]:not([hidden]), img[src]:not([hidden])');
  if (preview && preview.dataset.kind !== '对象示意') {
    const data = thumbnail(preview);
    if (data) return data;
  }
  const shot = await host.capturePreview();
  if (!validAttachment(shot?.image)) return '';
  const image = new Image();
  image.src = shot.image;
  await image.decode();
  return thumbnail(image);
}

export function createVersionInfo(c, onThumbnail) {
  const { host } = c;
  const notify = () => document.dispatchEvent(new Event('workbench-version'));
  function loaded() {
    const { ref, bound } = c;
    const game = host.current();
    const { item, version } = locate(ref.doc, bound);
    if (version.kind === 'starter') return;
    const hash = item.sha256;
    const previous = ref.doc.thumbnails?.[hash];
    const active = () =>
      ref === c.ref &&
      bound === c.bound &&
      host.current() === game &&
      !ref.doc.archived &&
      ref.doc.thumbnails?.[hash] === previous &&
      !c.unsaved &&
      !ref.doc.drafts.some((draft) => draft.packageId === bound);
    let attempts = 0;
    async function capture() {
      if (!active()) return;
      let data;
      try {
        if (game.ready && !host.packageBusy && !game.workspace.pending() && !(await host.snapshot()).changed)
          data = await previewImage(host);
      } catch {
        // A late-loading, tainted or unsupported canvas must not interrupt editing.
      }
      if (!data) {
        if (++attempts < 6) setTimeout(capture, 1800);
        return;
      }
      c.run(async () => {
        if (!active()) return;
        await c.change((doc) => {
          (doc.thumbnails ??= {})[hash] = data;
        });
        // Preserve the search input, focus and scroll if the history is already open.
        onThumbnail(hash, data);
      }, true);
    }
    if (active())
      checkedThumbnail(previous).then((valid) => {
        if (!valid && active()) setTimeout(capture, 850);
      });
  }

  // The conversation and the file watcher can discover the same output in
  // either order. Keep pending notes scoped to this project handle only.
  function noteVersion(item) {
    const ref = c.ref;
    const note = typeof item?.summary === 'string' ? item.summary.trim().slice(0, 2000) : '';
    if (!ref || ref.doc.archived || !note || !checksum.test(item.hash)) return;
    const notes = (ref.agentNotes ??= new Map());
    if (notes.has(item.hash)) return;
    notes.set(item.hash, note);
    c.run(async () => {
      if (ref !== c.ref || ref.doc.archived) return;
      const v = ref.doc.versions.find(
        (version) => version.kind === 'detected' && version.packages.some((f) => f.sha256 === item.hash),
      );
      if (!v || v.note || ref.doc.log.some((entry) => entry.versionId === v.id && entry.updated)) return;
      await c.change((doc) => {
        const target = doc.versions[v.seq - 1];
        target.note = note;
        target.author ||= 'Agent';
      });
      if (c.page === 'versions') c.redraw(true);
    }, true);
  }

  return { loaded, noteVersion, notify };
}

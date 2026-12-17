import { uid } from '../host/bridge.js';
import { iso, clone, finite } from '../host/values.js';

export function createRecords({ state, journal, drafts }) {
  const { review, player, tools } = state;
  const { renderJournal } = journal;
  const { scheduleSave } = drafts;
  function stamp() {
    return {
      at: iso(),
      elapsedMs: finite(player.metric.elapsedMs) ? player.metric.elapsedMs : null,
      frame: finite(player.metric.frame) ? player.metric.frame : null,
      paused: player.paused,
      metrics: clone(player.metric),
    };
  }
  function addRecord(kind, extra = {}) {
    if (!review.active) return;
    const record = { id: uid(), kind, ...stamp(), ...extra };
    review.active.records.push(record);
    tools.workbench?.recordChanged(record, review.active);
    if (!['load', 'pause', 'resume'].includes(kind)) tools.workbench?.projects?.changed();
    if (kind === 'transform' || kind === 'visibility' || kind === 'undo')
      tools.workbench?.layoutEdit(review.active.adapter, record);
    if (review.browseId === review.active.id && review.filter === 'review') renderJournal();
    scheduleSave();
    return record;
  }
  function fingerprint(bytes, session) {
    if (!globalThis.crypto?.subtle) return;
    crypto.subtle
      .digest('SHA-256', bytes)
      .then((buf) => {
        session.source.sha256 = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join(
          '',
        );
        scheduleSave();
      })
      .catch(() => {});
  }

  return { stamp, addRecord, fingerprint };
}

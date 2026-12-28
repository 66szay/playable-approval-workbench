import { uid } from './bridge.js';

// Modal previews can outlive a project switch. Never send a release to a
// replacement game (including a replay candidate with the same session id).
export function holdPlayable(bridge, timeline) {
  const { iframe, session } = bridge;
  if (!iframe || !session) return () => {};
  const id = uid();
  const releaseTimeline = timeline.holdPlayback();
  const current = () => iframe === bridge.iframe && session === bridge.session;
  const hold = () => {
    if (current()) bridge.post('referenceHold', { id, held: true });
  };
  // A newly mounted iframe may still be waiting for its runtime to load.
  iframe.addEventListener('load', hold);
  hold();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    iframe.removeEventListener('load', hold);
    if (current()) bridge.post('referenceHold', { id, held: false });
    releaseTimeline();
  };
}

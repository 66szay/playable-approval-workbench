import { createAutoplay } from './autoplay.js';
import { createAutoplayRecorder } from './autoplay-record.js';

// Keep the executor in the opaque gameplay frame. Registration supplies data
// only. Starting a run always requires a command from the workbench.
export function installAutoplay({ clock, replay, send, repeat, cancelRepeat }) {
  let declared = false,
    runId;
  const notify = (type, payload) => send(type, { ...payload, runId });
  const player = createAutoplay({ clock, send: notify, repeat, cancelRepeat });
  const recorder = createAutoplayRecorder({ clock, send: notify });
  window.__WB_AUTOPLAY__ = (data) => {
    if (declared || replay.playing) return;
    declared = true;
    try {
      const json = JSON.stringify(data);
      if (!json || json.length > 131072) throw Error();
      send('autoplayManifest', { json });
    } catch {
      send('autoplayManifest', { json: '' });
    }
  };
  document.addEventListener(
    'DOMContentLoaded',
    () => {
      if (!replay.playing) send('autoplayReady', {});
    },
    { once: true },
  );

  function reset() {
    player.stop('本轮托管已结束');
    recorder.cancel();
  }
  function command({ action, plan, live, runId: next }) {
    if (replay.playing) return;
    try {
      if (action === 'play' || action === 'record') runId = next;
      if (action === 'play') player.start(plan, live);
      if (action === 'record') recorder.start();
      if (action === 'save') recorder.stop();
      if (action === 'stop') reset();
    } catch (e) {
      reset();
      notify('autoplayStatus', { state: 'error', message: e.message });
    }
  }
  return { command, reset };
}

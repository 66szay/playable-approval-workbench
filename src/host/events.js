import { $ } from '../ui/dom.js';
import { iso, clone, finite } from './values.js';
import { limits, pushBounded, trackPerformance } from '../review/metrics.js';

export function createEvents({
  state,
  toast,
  bridge,
  changeMode,
  journal,
  drafts,
  records,
  annotations,
  controls,
  hierarchy,
  inspector,
}) {
  const { review, player, scene, editing, tools } = state;
  const { post } = bridge;
  const { renderJournal } = journal;
  const { scheduleSave } = drafts;
  const { stamp, addRecord } = records;
  const { attachCapture } = annotations;
  const { syncControls, shortcut } = controls;
  const { indexTree, applyVisibilityState } = hierarchy;
  const { showBounds, showInspection, inspectResponse, selectObject } = inspector;
  // A sandboxed iframe can miss pointerout when the mouse jumps directly
  // back to the host. Ignore any earlier frame that is still in transit.
  let outsideStamp = 0;
  window.addEventListener(
    'pointermove',
    (event) => {
      if (!player.picking || !$('world-overlay').hidden || event.target === player.iframe) return;
      outsideStamp = performance.timeOrigin + event.timeStamp;
      tools.pickPreview.clear();
    },
    true,
  );
  function receive(event) {
    const m = bridge.receive(event);
    if (!m) return;
    const p = m.payload || {};
    tools.timeline.receive(m.type, p);
    switch (m.type) {
      case 'fileDropPort':
        tools.fileDrop.connect(event.ports[0]);
        break;
      case 'paramsChanged':
        tools.workbench.paramsChanged();
        break;
      case 'worldView':
        tools.worldControls.update(p);
        syncControls();
        break;
      case 'pickPreview':
        // Camera queries are consumed by the bridge. Only direct iframe
        // pointer moves reach this handler.
        if (
          !p.requestId &&
          (!p.node || p.stamp >= outsideStamp) &&
          player.picking &&
          player.paused &&
          !editing.busy &&
          !tools.timeline.active &&
          !tools.brush.active &&
          $('world-overlay').hidden
        )
          tools.pickPreview.show(p.node, p.viewport);
        break;
      case 'toolShortcut':
        shortcut(p.code);
        break;
      case 'ready':
        if (review.active.adapter && review.active.adapter !== p.adapter) {
          scene.selectedIds.clear();
          scene.inspected.clear();
          scene.rangeAnchor = null;
          scene.selectedId = null;
          showInspection(null);
          scene.nodeList = [];
          scene.expanded.clear();
        }
        player.ready = true;
        player.capabilities = p.capabilities || {};
        review.active.adapter = p.adapter;
        review.active.capabilities = clone(player.capabilities);
        $('adapter-label').textContent = String(p.adapter || '已连接');
        post('tree');
        syncControls();
        tools.workbench.ready(p.adapter);
        scheduleSave();
        break;
      case 'mode': {
        const wasPaused = player.paused;
        player.paused = !!p.paused;
        player.picking = !!p.picking;
        syncControls();
        if (player.paused !== wasPaused) {
          if (finite(p.frame)) player.metric.frame = p.frame;
          if (finite(p.elapsedMs)) player.metric.elapsedMs = p.elapsedMs;
          addRecord(player.paused ? 'pause' : 'resume');
          if (player.paused && scene.selectedId != null && !editing.busy && !tools.timeline.active)
            post('inspect', { id: scene.selectedId, ids: [...scene.selectedIds] });
          if (!player.paused) showBounds(null);
        }
        break;
      }
      case 'tree':
        if (!Array.isArray(p.nodes)) break;
        if (review.active.adapter === 'dom')
          $('adapter-label').textContent = p.nodes.some((n) => n?.kind === 'webgl-draw')
            ? 'DOM + WebGL'
            : p.canvasLayers
              ? 'DOM + Canvas 2D'
              : 'dom';
        indexTree(p.nodes);
        break;
      case 'visibilityState':
        if (Array.isArray(p.rows)) applyVisibilityState(p.rows);
        break;
      case 'selected':
        if (tools.timeline.active) break;
        if (!editing.busy && (p.id != null || p.world || player.picking)) {
          selectObject(p.id, p);
          // Stay in selection mode for repeated clicks. W/E/R with no target
          // use a single pick to reveal the requested transform handles.
          if (player.picking && p.id != null && editing.transformTool !== 'hand' && !scene.multiSelect)
            changeMode(player.paused, false);
        }
        break;
      case 'inspection':
        if (!tools.timeline.active) inspectResponse(p);
        break;
      case 'metrics': {
        player.metric = {
          fps: finite(p.fps) ? p.fps : null,
          drawCalls: finite(p.drawCalls) ? p.drawCalls : null,
          frame: finite(p.frame) ? p.frame : null,
          elapsedMs: finite(p.elapsedMs) ? p.elapsedMs : null,
          source: p.source || null,
        };
        for (const [id, val] of [
          ['fps-value', player.metric.fps],
          ['draw-value', player.metric.drawCalls],
          ['frame-value', player.metric.frame],
        ]) {
          $(id).textContent =
            val == null ? '—' : String(id === 'fps-value' ? Math.round(val * 10) / 10 : val);
        }
        review.active.metricsSource = player.metric.source;
        trackPerformance(review.active, { at: iso(), paused: player.paused, ...player.metric });
        if (review.browseId === review.active.id && review.filter === 'performance') renderJournal();
        break;
      }
      case 'capture':
        attachCapture(p);
        break;
      case 'event':
        pushBounded(review.active, 'events', { ...stamp(), ...p }, limits.events);
        if (review.browseId === review.active.id && review.filter === 'events') renderJournal();
        scheduleSave();
        break;
      case 'error':
        toast(p.message || '试玩发生错误');
        pushBounded(
          review.active,
          'events',
          { ...stamp(), kind: 'error', name: p.message || '试玩发生错误' },
          limits.events,
        );
        if (review.browseId === review.active.id && review.filter === 'events') renderJournal();
        scheduleSave();
        break;
    }
  }

  return { receive };
}

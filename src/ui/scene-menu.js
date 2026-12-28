import { $, element } from './dom.js';
import { timecode } from '../timeline/history.js';
import { nearestState } from '../timeline/track.js';
import { reason } from '../timeline/markers.js';

export function sceneEntries(points, records, current, events = [], limit = 36) {
  const scenes = new Map();
  for (const event of events) {
    if (event.kind !== 'custom' || event.name !== 'scene' || event.supersededBy != null) continue;
    const { name, description } = event.detail || {};
    if (typeof name !== 'string' || !name.trim() || !Number.isFinite(event.elapsedMs)) continue;
    // Never attach a scene name to a picture taken before the transition.
    const frame = points.find((f) => f.ms >= event.elapsedMs);
    if (!frame || frame.ms - event.elapsedMs > 250) continue;
    scenes.set(frame.serial, {
      name: name.trim().slice(0, 100),
      description: typeof description === 'string' ? description.trim().slice(0, 240) : '',
    });
  }
  // A record with a serial must match that exact picture. Live annotations
  // use the same time tolerance as the journal's jump command.
  const notes = new Map();
  for (const row of records) {
    if (row.kind !== 'annotation' || row.supersededBy != null) continue;
    const serial = row.recordedFrame;
    const near = !serial && Number.isFinite(row.elapsedMs) && nearestState(points, row.elapsedMs);
    if (!serial && (!near || Math.abs(near.ms - row.elapsedMs) > 250)) continue;
    const id = serial || near.serial;
    const count = (notes.get(id)?.count || 0) + 1;
    notes.set(id, { row, count, approximate: !!near && near.ms !== row.elapsedMs });
  }
  const ranked = [];
  for (const [i, frame] of points.entries()) {
    const note = notes.get(frame.serial);
    const scene = scenes.get(frame.serial);
    let priority = 0;
    if (frame === current || !i) priority = 5;
    else if (scene) priority = 4;
    else if (note || frame.note || frame.pin) priority = 3;
    else if (frame.stop || frame.highlight === 'change') priority = 2;
    else if (frame.highlight === 'input') priority = 1;
    if (priority) ranked.push({ frame, scene, note, priority });
  }
  const entries = ranked
    .sort((a, b) => b.priority - a.priority || b.frame.serial - a.frame.serial)
    .slice(0, limit)
    .sort((a, b) => b.frame.serial - a.frame.serial);
  return { entries, more: ranked.length > entries.length };
}

function describe({ frame, scene, note }, first) {
  const at = timecode(frame.ms);
  if (note) {
    const label = [scene?.name, note.row.target?.name || '通用批注'].filter(Boolean).join(' · ');
    return [
      label + (note.count > 1 ? ' · ' + note.count + ' 条' : ''),
      (note.approximate ? '就近 ' : '') + at + ' · ' + (note.row.text || '画笔标记'),
    ];
  }
  let label = reason(frame);
  if (frame === first && !frame.pin && !frame.note) label = frame.serial === 1 ? '开场画面' : '最早画面';
  else if (!frame.pin && !frame.note && !frame.stop && !frame.highlight) label = '当前回看';
  return [scene?.name || label, at + ' · ' + (scene?.description || '录制帧 ' + frame.serial)];
}

export function createSceneMenu({ track, records, events, position, freeze, select, leave, startStage, busy, toast }) {
  const toggle = $('scene-switch');
  const popup = $('scene-menu');
  const list = $('scene-list');
  const stages = $('stage-list');
  const download = $('stage-export');
  let preview = { stages: [] };
  const restart = $('scene-restart');
  const live = $('scene-live');
  const icon = $('scene-icon').content;
  restart.prepend(toggle.querySelector('svg').cloneNode(true));
  function close() {
    if (popup.matches(':popover-open')) popup.hidePopover();
  }
  function populate() {
    freeze();
    const current = position();
    restart.setAttribute('aria-pressed', String(!current && !preview.active));
    live.hidden = !current;
    $('scene-stages').hidden = !preview.stages.length;
    download.hidden = !preview.active;
    download.disabled = busy();
    stages.replaceChildren();
    for (const stage of preview.stages) {
      const button = element('button');
      button.type = 'button';
      button.dataset.stage = stage.id;
      button.setAttribute('aria-pressed', String(!current && stage === preview.active));
      button.append(icon.cloneNode(true), element('strong', '', stage.name));
      if (stage.description) button.append(element('span', '', stage.description));
      button.title = [stage.name, stage.description].filter(Boolean).join(' · ');
      stages.append(button);
    }
    const points = track.available ? track.points : [];
    const { entries, more } = sceneEntries(points, records(), current, events?.());
    list.replaceChildren();
    for (const entry of entries) {
      const [label, info] = describe(entry, points[0]);
      const button = element('button');
      button.type = 'button';
      button.dataset.serial = entry.frame.serial;
      button.setAttribute('aria-pressed', String(entry.frame === current));
      button.append(icon.cloneNode(true), element('strong', '', label), element('span', '', info));
      button.title = label + ' · ' + info;
      list.append(button);
    }
    if (!entries.length) list.append(element('p', '', '本轮还没有可回看的画面。'));
    if (more) list.append(element('p', '', '更多时间点可在时间线上查看。'));
    $('scene-scroll').scrollTop = 0;
    const rect = toggle.getBoundingClientRect();
    popup.style.left = Math.max(8, Math.min(rect.left, innerWidth - 308)) + 'px';
    const top = Math.max(8, Math.min(rect.bottom + 5, innerHeight - 260));
    popup.style.top = top + 'px';
    const height = preview.stages.length ? 548 : 420;
    popup.style.maxHeight = Math.min(height, innerHeight - top - 8) + 'px';
  }
  popup.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') populate();
  });
  popup.addEventListener('toggle', (event) => {
    // Keep the focused row mounted until the browser restores the trigger.
    if (event.newState === 'closed') {
      list.replaceChildren();
      stages.replaceChildren();
    } else {
      const selected = popup.querySelector('[aria-pressed=true]') || restart;
      selected.scrollIntoView({ block: 'nearest' });
      if (toggle.matches(':focus-visible')) selected.focus();
    }
  });
  popup.addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const options = [...popup.querySelectorAll('button:not([hidden]):enabled')];
    const next = options.indexOf(event.target) + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1);
    options[(next + options.length) % options.length].focus();
  });
  window.addEventListener('resize', close);
  popup.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    close();
    if (button === download) return;
    if (busy() || toggle.disabled) return toast('操作中，请稍后再切换画面');
    if (button === restart) return startStage('');
    if (button.dataset.stage) return startStage(button.dataset.stage);
    if (button === live) return leave();
    // The recording can advance or evict samples while the menu is open.
    const frame = track.points.find((f) => f.serial === Number(button.dataset.serial));
    if (!frame || !track.usable(frame)) return toast('此画面已移出录制缓存');
    select(frame);
  });
  let label = '';
  function update(cursor) {
    const value = cursor ? '回看 ' + timecode(cursor.ms, false) : preview.active?.name || '完整作品';
    if (value === label) return;
    label = value;
    $('scene-label').textContent = value;
    toggle.title = value + ' · 选择试玩入口或回看画面';
    toggle.setAttribute('aria-label', value + '，选择作品场景');
  }
  function setPreview(next) {
    preview = next;
    if (next.warning) toast(next.warning);
    update(null);
  }
  return { update, close, setPreview };
}

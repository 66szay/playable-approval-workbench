import { $, element, say } from '../ui/dom.js';
import { timecode } from '../timeline/history.js';

const actionIcons = {
  replace: 'M4 8h16l-4-4M20 16H4l4 4',
  restore: 'M4 4v6h6M4 10a8 8 0 1 1 1.2 6',
  save: 'M12 3v12m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4',
};

// These players belong to the inspector, outside the recorded game frame.
export function createAudioLibrary(audio, visible) {
  const group = $('group-audio'),
    list = group.querySelector('.resource-list'),
    toolbar = group.querySelector('.audio-toolbar'),
    filter = $('audio-filter'),
    stopButton = $('audio-stop'),
    collapse = $('audio-collapse'),
    empty = element('small', 'quiet');
  const rows = new Map();
  let active, selected,
    matches = [],
    pending = [],
    loading = 0;

  // Limit the number of simultaneous metadata readers. Retain only the label,
  // never a decoded buffer or a player per asset after inspecting the file.
  function measure() {
    while (loading < 3 && pending.length && visible() && group.open) {
      const row = pending.shift();
      if (row.measured) continue;
      row.measured = true;
      loading++;
      const probe = new Audio();
      probe.preload = 'metadata';
      probe.onloadedmetadata = probe.onerror = () => {
        const seconds = probe.duration;
        row.time.textContent = Number.isFinite(seconds) ? seconds.toFixed(seconds < 1 ? 3 : 2) + 's' : '—';
        row.time.title = Number.isFinite(seconds) ? Math.round(seconds * 1000) + ' 毫秒' : '无法读取时长';
        probe.onloadedmetadata = probe.onerror = null;
        probe.removeAttribute('src');
        probe.load();
        loading--;
        measure();
      };
      probe.src = row.url;
    }
  }

  function mark(row, playing) {
    row.node.classList.toggle('playing', playing);
    row.play.setAttribute('aria-pressed', playing);
    row.play.title = (playing ? '停止试听 ' : '试听 ') + row.name;
    row.play.setAttribute('aria-label', row.play.title);
    stopButton.hidden = !playing;
    stopButton.textContent = playing ? '停止试听 · ' + row.name : '';
  }
  function stop() {
    if (!active) return;
    const { player, row } = active;
    active = null;
    player.pause();
    player.removeAttribute('src');
    player.load();
    mark(row, false);
  }
  function listen(row) {
    const same = active?.row === row;
    stop();
    if (same) return;
    const player = new Audio(row.url);
    active = { player, row };
    mark(row, true);
    player.onended = () => {
      if (active?.player === player) stop();
    };
    player.play().catch(() => {
      if (active?.player !== player) return;
      stop();
      say('asset-status', '无法试听 ' + row.name + '，请检查音频格式或浏览器播放权限');
    });
  }

  function usage(row, uses) {
    const count = uses.length;
    row.next = count ? row.next % count : 0;
    const target = uses[row.next];
    if (row.lastCount === count && row.target === target?.id) return;
    row.target = target?.id;
    row.lastCount = count;
    const shared = target?.shared > 1 ? ' · ' + target.shared + ' 项内容相同，无法区分来源' : '';
    const label = count
      ? '定位第 ' + (row.next + 1) + ' 处 · ' + timecode(target.start) + shared
      : '本轮未触发';
    row.seek.disabled = !count;
    row.seek.textContent = count ? (shared ? '≈' : '') + count + ' 次' : '未触发';
    row.seek.title = label + (row.draft ? ' · 次数按已应用的音频统计' : '');
    row.seek.setAttribute('aria-label', row.name + ' · ' + row.seek.title);
  }
  function card(w, a, { bindCard, actionsFor, fileSize }) {
    const i = a.i,
      url = w.current(i),
      name = audio.name(i) || a.binding?.name || a.name;
    const cached = rows.get(i);
    if (cached?.url === url && cached.name === name) return cached;
    if (active && active.row === cached) stop();
    const node = element('article', 'asset-card audio-row');
    bindCard(node, a);
    const play = element('button', 'audio-play');
    const title = element('strong', 'audio-name', name);
    title.title = [name, a.name, a.binding?.id, ...(a.binding?.usedBy || []), fileSize(url), a.resource]
      .filter(Boolean)
      .join(' · ');
    const time = element('span', 'audio-duration', '…');
    const seek = element('button', 'audio-uses');
    const draft = w.staged.get(i) !== w.applied.get(i);
    const row = { node, play, name, i, url, time, seek, next: 0, draft };
    rows.set(i, row);
    play.type = seek.type = 'button';
    play.dataset.assetAction = 'preview';
    seek.dataset.assetAction = 'seek';
    play.setAttribute('aria-pressed', 'false');
    play.title = '试听 ' + name;
    play.setAttribute('aria-label', play.title);
    play.onclick = () => listen(row);
    seek.onclick = () => {
      const uses = audio.uses(i);
      if (!uses.length) return;
      stop();
      const target = uses[row.next % uses.length];
      if (!audio.seek(target)) {
        say('asset-status', '此处暂无可回看的录制帧');
        return;
      }
      select(i);
      row.next++;
      usage(row, uses);
    };
    const actions = actionsFor(a);
    for (const button of actions.children) {
      button.title = button.textContent + ' ' + name;
      button.setAttribute('aria-label', button.title);
      const icon = actionIcons[button.dataset.assetAction];
      button.innerHTML =
        '<svg class="ui-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="' + icon + '"/></svg>';
    }
    node.append(play, title, seek, time, actions);
    return row;
  }

  // Only counts and visibility change during gameplay. Keep the current
  // preview, focus and scroll position when new instances arrive.
  function refresh() {
    if (!visible() || !group.open) return;
    let used = 0,
      shown = 0;
    for (const row of matches) {
      const uses = audio.uses(row.i);
      if (uses.length) used++;
      usage(row, uses);
      const hidden = filter.value !== 'all' && (filter.value === 'used') !== !!uses.length;
      if (row.node.hidden !== hidden) row.node.hidden = hidden;
      if (!hidden) shown++;
    }
    if (active && (!active.row.node.isConnected || active.row.node.hidden)) stop();
    const labels = ['全部 ' + matches.length, '已触发 ' + used, '未触发 ' + (matches.length - used)];
    labels.forEach((label, index) => {
      if (filter.options[index].text !== label) filter.options[index].text = label;
    });
    empty.hidden = !!shown;
    collapse.hidden = !shown;
  }
  filter.onchange = refresh;
  audio.subscribe(refresh);
  stopButton.onclick = stop;
  document.addEventListener('workbench-pane', () => {
    if (!visible()) stop();
  });
  $('focus-stage').addEventListener('click', stop);
  $('brush-button').addEventListener('click', stop);
  collapse.onclick = () => {
    group.open = false;
    group.querySelector('summary').focus();
  };
  function select(index) {
    rows.get(selected)?.node.classList.remove('selected');
    selected = index;
    rows.get(selected)?.node.classList.add('selected');
  }
  return {
    render(w, needle, helpers) {
      const all = w.items.filter((a) => a.mime.startsWith('audio/'));
      const filtered = !needle
        ? all
        : all.filter((a) => helpers.matches(a, needle) || audio.name(a.i)?.toLowerCase().includes(needle));
      group.querySelector('summary span').textContent =
        (needle ? filtered.length + ' / ' : '') + all.length + ' 个';
      group.ontoggle = () => {
        if (!group.open) return stop();
        if (!visible()) return;
        toolbar.hidden = !filtered.length;
        empty.textContent = all.length ? '没有匹配的音频' : '未识别到音频';
        const next = filtered.map((a) => card(w, a, helpers));
        if (!empty.isConnected || next.length !== matches.length || next.some((row, i) => row !== matches[i]))
          list.replaceChildren(...next.map((row) => row.node), empty);
        matches = next;
        select(selected);
        refresh();
        pending = matches.filter((row) => !row.measured);
        measure();
      };
      group.ontoggle();
    },
    reveal(index) {
      filter.value = 'all';
      refresh();
      select(index);
      const row = rows.get(index);
      if (row) row.node.scrollIntoView({ block: 'center' });
      else if ($('group-model').open) $('asset-search').scrollIntoView({ block: 'start' });
      else group.querySelector('summary').scrollIntoView({ block: 'nearest' });
    },
    reset() {
      stop();
      matches = [];
      pending = [];
      rows.clear();
      selected = undefined;
      filter.value = 'all';
      toolbar.hidden = collapse.hidden = true;
    },
  };
}

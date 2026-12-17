// Plot actual parent edges, not a connecting line between adjacent rows.
// The edge deliberately disappears when either end is filtered out.
export function connectVersions(host) {
  const ns = 'http://www.w3.org/2000/svg';
  let list;
  function draw() {
    if (!list) return;
    list.querySelector('.pj-connections')?.remove();
    if (getComputedStyle(list).display === 'flex') return;
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'pj-connections');
    svg.setAttribute('width', String(list.clientWidth));
    svg.setAttribute('height', String(list.scrollHeight));
    const box = list.getBoundingClientRect();
    const nodes = new Map();
    for (const row of list.querySelectorAll('.pj-version')) {
      const dot = row.querySelector('.pj-dot');
      const rect = dot.getBoundingClientRect();
      if (!rect.width) continue;
      nodes.set(row.dataset.value, {
        parent: row.dataset.parent,
        x: rect.left + rect.width / 2 - box.left,
        y: rect.top + rect.height / 2 - box.top + list.scrollTop,
      });
    }
    for (const point of nodes.values()) {
      const a = nodes.get(point.parent);
      if (!a) continue;
      const path = document.createElementNS(ns, 'path');
      const fork = point.x !== a.x;
      if (fork) path.setAttribute('class', 'pj-fork-path');
      const s = fork
        ? ' V' + (point.y - 17) + ' Q' + a.x + ' ' + (point.y - 8) + ' ' + point.x + ' ' + (point.y - 8)
        : '';
      path.setAttribute('d', 'M' + a.x + ' ' + (a.y + 6) + s + ' V' + (point.y - 6));
      svg.append(path);
    }
    list.prepend(svg);
  }
  const observer = new ResizeObserver(draw);
  function update() {
    observer.disconnect();
    list = host.querySelector('.pj-version')?.closest('.pj-scroll');
    if (list) {
      observer.observe(list);
      draw();
    }
  }
  return { update };
}

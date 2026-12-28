// Leave the parent on the child's column so a fork across a later mainline
// version does not appear to start at that version. Use the outer gutter if
// another visible dot or card blocks that column.
function edgePath(parent, child, columns) {
  let lane = child.x;
  for (const row of columns.values()) {
    if (row.y > parent.y && (row.x === lane || lane >= row.left - 1)) {
      lane = 1;
      break;
    }
  }
  const start = parent.y + 6, end = child.y - 6;
  let d = `M${parent.x} ${start}`;
  if (lane !== parent.x)
    d += ` C${parent.x} ${start + 12} ${lane} ${start + 8} ${lane} ${start + 20}`;
  if (lane !== child.x)
    d += ` V${end - 20} C${lane} ${end - 8} ${child.x} ${end - 12} ${child.x} ${end}`;
  else d += ` V${end}`;
  return d;
}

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
    const nodes = new Map(), columns = new Map();
    for (const row of list.querySelectorAll('.pj-version')) {
      const dot = row.querySelector('.pj-dot');
      const rect = dot.getBoundingClientRect();
      if (!rect.width) continue;
      const point = {
        x: rect.left + rect.width / 2 - box.left,
        y: rect.top + rect.height / 2 - box.top + list.scrollTop,
        left: row.getBoundingClientRect().left - box.left,
      };
      const parent = nodes.get(row.dataset.parent);
      if (parent) {
        const path = document.createElementNS(ns, 'path');
        if (dot.classList.contains('fork')) path.setAttribute('class', 'pj-fork-path');
        path.setAttribute('d', edgePath(parent, point, columns));
        svg.append(path);
      }
      nodes.set(row.dataset.value, point);
      columns.set(point.x, point);
    }
    list.prepend(svg);
  }
  let horizontal;
  const observer = new ResizeObserver(() => {
    if (!list) return;
    const narrow = getComputedStyle(list).display === 'flex';
    // A narrower card can wrap its status or summary onto another line.
    // Keep its actions reachable without jumping back from unrelated history.
    const card = list.querySelector('.pj-version-card:has([aria-current])');
    const rect = card?.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (rect?.width && (horizontal !== narrow ||
        (rect.top < box.bottom && rect.bottom > box.top && rect.left < box.right && rect.right > box.left)))
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    horizontal = narrow;
    draw();
  });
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

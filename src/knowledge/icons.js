const paths = {
  close: 'M6 6l12 12M18 6 6 18',
  enlarge: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  manage: 'M4 7h8m4 0h4M4 17h4m4 0h8M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M12 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  overview: 'M4 4h16v16H4zM4 10h16M10 10v10',
  import: 'M4 15v5h16v-5M12 3v12m-5-5 5 5 5-5',
  analyze: 'M4 18V5h6l3 3h7v3M16 12a4 4 0 1 1 0 8 4 4 0 0 1 0-8M19 19l3 3M4 18h5',
  new: 'M4 12h16M12 4v16',
  all: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z',
  model: 'm3 7 9-5 9 5v10l-9 5-9-5V7Zm0 0 9 5 9-5M12 12v10',
  effect: 'm12 3 2.3 6.7L21 12l-6.7 2.3L12 21l-2.3-6.7L3 12l6.7-2.3ZM4 3v4M2 5h4M19 16v5M16.5 18.5h5',
  spine:
    'M8 3a2.5 2.5 0 1 0-3 3l3 5m2 1 6-4M9 14l-2 4m4-4 5 4M6 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 20a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 19a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  image: 'M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M14 8h1',
  motion: 'M8 4v16l13-8L8 4M3 4v16',
  video: 'M3 6h13v12H3zM16 10l5-3v10l-5-3',
  audio: 'M9 18V5l11-2v13M9 9l11-2M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M14 16a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  settlement: 'M6 3h12v5a6 6 0 0 1-12 0V3Zm0 2H2c0 4 1 6 5 6m11-6h4c0 4-1 6-5 6m-5 3v6m-5 1h10',
  hud: 'M3 4h18v16H3zM3 10h18M6 7h3M15 7h3',
  guide: 'M9 11V4a2 2 0 0 1 4 0v7l6 1a2 2 0 0 1 2 2l-1 7H9l-6-7a2 2 0 0 1 3-2l3 2v-3Z',
  ui: 'm3 7 9-5 9 5-9 5Zm0 5 9 5 9-5M3 17l9 5 9-5',
  card: 'M4 4h13v16H4zM8 9h5M8 13h5M20 7v10',
  case: 'M4 8h16v11H4zM9 8V5h6v3M4 12h16M11 12v2h2v-2',
  workflow: 'M2 3h7v6H2zM15 15h7v6h-7zM9 6h9v9M3 17h7M7 14l3 3-3 3',
  script: 'm8 6-6 6 6 6M16 6l6 6-6 6M14 3l-4 18',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4',
  module: 'm4 6 8-4 8 4v12l-8 4-8-4zm0 0 8 4 8-4M12 10v12m-4-18 8 4v4',
  scene: 'M4 4h16v13H4zM8 21h8m-4-4v4M9 7l5 3-5 3Z',
  selected: 'm5 12 4 4L19 6',
};
export function icon(kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'),
    path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ui-icon');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', paths[kind] || paths.file);
  svg.append(path);
  return svg;
}

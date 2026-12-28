import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAutoplay,
  selectAutoplay,
  stripAutoplayPreview,
  stripAutoplayPreviewBytes,
  target,
  validateAutoplayPlan,
  withAutoplayPreview,
} from '../../src/source/autoplay.js';

const main = {
  name: '主线',
  goal: '合并两枚硬币并交付 <订单>',
  steps: [
    { action: 'waitFor', target: '#board', text: '金币', timeout: 60000 },
    { action: 'wait', ms: 0 },
    { action: 'drag', from: '[data-slot="1"]', to: [0.75, 0.5], duration: 360, input: 'pointer' },
    { action: 'tap', target: 'button.primary[data-id=deliver]', label: '交付订单', input: 'mouse' },
    { action: 'key', code: 'Enter', duration: 0 },
  ],
};
const part = {
  name: '送货',
  goal: '完成配送',
  stageId: 'drive',
  steps: [{ action: 'tap', target: 'canvas' }],
};
const data = { version: 1, plans: [main, part] };
const script = (value) =>
  '<script type="application/json" id="playable-autoplay">' +
  JSON.stringify(value).replace(/</g, '\\u003c') +
  '</script>';
const manifest = script(data);
const html = '<!doctype html><html lang="zh"><head><meta charset="utf-8">' + manifest + '</head>';

test('static and registered plans use the same explicit stage and never fall back to another route', () => {
  assert.deepEqual(parseAutoplay(html), { plan: main });
  assert.deepEqual(parseAutoplay(html, 'drive'), { plan: part });
  assert.deepEqual(selectAutoplay(data, 'drive'), { plan: part });
  assert.match(parseAutoplay(html, 'other').warning, /当前阶段/);
  assert.match(selectAutoplay({ version: 1, plans: [part] }).warning, /完整作品/);
  const mixedCase = manifest.replace(
    '<script type="application/json" id="playable-autoplay">',
    "<SCRIPT ID='playable-autoplay' data-note='1 > 0' TYPE = 'application/json'>",
  );
  assert.deepEqual(parseAutoplay(mixedCase), { plan: main });
});

test('only active declarations in a bounded head are read, without evaluating game markup', () => {
  for (const example of [
    '<!--' + manifest + '-->',
    '<template><template></template><div>' + manifest + '</div></template>',
    '<script>throw Error("no"); const sample = ' +
      JSON.stringify(manifest).replace(/<\//g, '<\\/') +
      '</script>',
    '<script data-example=\' id="playable-autoplay"\' type="application/json">{}</script>',
    '<title>' + manifest + '</title>',
    '<style>' + manifest + '</style>',
    '<noscript>' + manifest + '</noscript>',
  ]) {
    assert.deepEqual(parseAutoplay(example), {});
    assert.deepEqual(parseAutoplay(example + manifest), { plan: main }, example.slice(0, 40));
  }
  for (const prefix of ['<body>', '<div>', '</head>', ' '.repeat(131072), '<!--'.repeat(32768)])
    assert.deepEqual(parseAutoplay(prefix + manifest), {});
  assert.match(parseAutoplay('<!--' + '中'.repeat(44000) + '-->' + manifest).warning, /128 KiB/);
});

test('bad JSON, ambiguous declarations, versions or unrelated invalid stages fail closed', () => {
  for (const invalid of [
    manifest + manifest,
    manifest.replace('application/json', 'text/javascript'),
    manifest.replace('<script ', '<script src="game.js" '),
    manifest.replace('"version"', 'version'),
    script(null),
    script({ ...data, version: '1' }),
    script({ ...data, source: 'evil()' }),
    script({ ...data, plans: [] }),
    script({ ...data, plans: [main, { ...main, stageId: '' }] }),
    script({ ...data, plans: [main, { ...part, stageId: '../' }] }),
    script({ ...data, plans: [main, { ...part, steps: [] }] }),
  ]) {
    const result = parseAutoplay(invalid);
    assert.ok(!result.plan && result.warning?.includes('无效'));
  }
  const plans = Array.from({ length: 34 }, (_, index) => ({ ...part, stageId: 's' + index }));
  assert.ok(selectAutoplay({ version: 1, plans }, 's0').warning);
});

test('validation copies coordinates and preserves zero, optional values and exact text checks', () => {
  const point = [0, 1];
  const steps = [
    { action: 'tap', target: point, input: 'touch', timeout: 100, duration: 0 },
    { action: 'waitFor', target: "[data-text='已 交付']", text: ' 2 / 2 ' },
    { action: 'drag', from: '#棋盘[data-target]', to: '.slot', duration: 1 },
    { action: 'drag', from: '@tile1', to: '@tile2', duration: 80 },
    ...['KeyA', 'KeyZ', 'ArrowRight', 'Space', 'Digit0'].map((code) => ({ action: 'key', code })),
  ];
  const plan = validateAutoplayPlan({ ...main, name: ' 主线 ', stageId: '', steps });
  assert.deepEqual(plan, { ...main, steps });
  point[0] = 0.25;
  assert.deepEqual(plan.steps[0].target, [0, 1]);
});

test('unknown actions, code, unbounded selectors and invalid timings never produce a partial plan', () => {
  for (const bad of [
    null,
    { action: '__proto__' },
    { action: 'eval', code: 'window.open()' },
    { action: 'tap', target: '#ok', js: 'go()' },
    { action: 'tap', target: '#ok', input: 'key' },
    { action: 'tap', target: '#ok', duration: 30001 },
    { action: 'tap', target: '#ok', timeout: 0 },
    { action: 'drag', from: '#a', to: '#b' },
    { action: 'drag', from: '#a', to: '#b', duration: 0 },
    { action: 'wait', ms: '1' },
    { action: 'wait', ms: 60001 },
    { action: 'waitFor', target: '#ok', text: 1 },
    { action: 'waitFor', target: '@tile', text: '100' },
    { action: 'waitFor', target: '#ok', timeout: 99 },
    { action: 'key', code: 'F5' },
    { action: 'key', code: 'KeyA', duration: 0.5 },
    ...[
      '',
      '*',
      '#1',
      'a[href]',
      '#a #b',
      '#a,#b',
      '.a:has(*)',
      '[data-a=1]',
      '#' + 'x'.repeat(160),
      [1],
      [0, 1, 2],
      ['1', 0],
      [-1, 1],
      [0, 1.1],
      [NaN, 1],
      new Array(2),
      null,
    ].map((target) => ({ action: 'tap', target })),
  ]) {
    assert.throws(() => validateAutoplayPlan({ ...main, steps: [main.steps[0], bad] }), /第 2 步/);
  }
});

test('scripts require a design goal and bounded steps, labels and total duration', () => {
  for (const patch of [
    { name: '  ' },
    { goal: null },
    { goal: 'a'.repeat(241) },
    { stageId: 4 },
    { steps: [] },
    { steps: new Array(2) },
    { steps: Array(301).fill({ action: 'wait', ms: 0 }) },
    { steps: [{ action: 'wait', ms: 0, label: 'a'.repeat(81) }] },
    {
      steps: [...Array(10).fill({ action: 'wait', ms: 60000 }), { action: 'key', code: 'KeyA', duration: 1 }],
    },
  ])
    assert.throws(() => validateAutoplayPlan({ ...main, ...patch }));
});

const checkpoint = { stage: '棋盘', point: 'merge:1', position: [0, -20.5, 100] };
const routed = {
  ...main,
  steps: [
    { action: 'drag', from: '$piece', to: '$slot_2', duration: 200, checkpoint },
    { action: 'waitFor', target: '$result' },
    { action: 'tap', target: '#ok', checkpoint: { stage: '订单', point: 'merge:1', position: [0, 0] } },
  ],
};

test('checkpoints identify groups from the first step and isolate live references from resolved targets', () => {
  const copy = validateAutoplayPlan(routed);
  assert.deepEqual(copy, routed);
  assert.notEqual(copy.steps[0].checkpoint.position, checkpoint.position);
  assert.throws(() => target('$slot'));
  assert.deepEqual(target([0, 1]), [0, 1]);
  const [first, next] = routed.steps;
  for (const steps of [
    [main.steps[0], first],
    [next],
    [first, next, first],
    ...[
      null,
      {},
      { ...checkpoint, stage: '' },
      { ...checkpoint, point: 'a b' },
      { ...checkpoint, point: 'a'.repeat(65) },
      { ...checkpoint, script: 'go()' },
      ...[[0], [1, 2, null], new Array(2), ['0', 1], [NaN, 2], [0, Infinity], [0, 1, 2, 3]].map(
        (position) => ({ ...checkpoint, position }),
      ),
    ].map((checkpoint) => [{ ...first, checkpoint }]),
    ...['$', '$1a', '$_a', '$a.b', '$a b', '$' + 'a'.repeat(65)].map((to) => [{ ...first, to }]),
  ])
    assert.throws(() => validateAutoplayPlan({ ...routed, steps }));
});

const start = '<!--wb-autoplay:start-->';
const end = '<!--wb-autoplay:end-->';
const probe = 'window.__WB_AUTOPLAY_STATE__ = () => ({stage:"棋盘", point:"merge:1"});';
const prefix = '\uFEFF<!DOCTYPE html>\r\n<html lang="zh"><head>\r\n<meta charset="utf-8">';
const original = prefix + '<title>试玩</title></head><body><script>play();</script></body></html>';

test('preview merge replaces one route, retains its sibling and probe, and restores exact original bytes', () => {
  const first = withAutoplayPreview(original, routed, probe);
  assert.ok(first.startsWith(prefix + start));
  assert.ok(first.includes('<script id="playable-autoplay-probe">' + probe + '</script>' + end));
  assert.deepEqual(parseAutoplay(first), { plan: routed });
  const combined = withAutoplayPreview(first, part);
  const revised = { ...routed, goal: '等待 </script> 与 $& 反馈' };
  const updated = withAutoplayPreview(combined, revised);
  assert.equal(withAutoplayPreview(updated, revised), updated);
  assert.equal(updated.split(start).length, 2);
  assert.ok(updated.includes(probe));
  assert.ok(!updated.includes(revised.goal));
  assert.deepEqual(parseAutoplay(updated, 'drive'), { plan: part });
  assert.deepEqual(parseAutoplay(updated), { plan: revised });
  assert.equal(stripAutoplayPreview(updated), original);
  const changedProbe = withAutoplayPreview(updated, part, 'window.state = () => null;');
  assert.ok(!changedProbe.includes(probe));
  assert.equal(stripAutoplayPreview(changedProbe), original);
  const fragment = '<!doctype html><canvas></canvas>';
  assert.equal(stripAutoplayPreview(withAutoplayPreview(fragment, main)), fragment);
});

test('strip requires a complete marked head block and never matches ordinary game code or a legacy script', () => {
  const wrapped = start + '\n' + manifest + '\n' + end;
  assert.equal(stripAutoplayPreview(prefix + wrapped), prefix);
  assert.throws(() => withAutoplayPreview(html, main), /旧版/);
  for (const source of [
    html,
    original,
    '<body>' + wrapped,
    '<template>' + wrapped + '</template>',
    '<script>const s = ' + JSON.stringify(wrapped).replace(/<\//g, '<\\/') + ';</script>',
    '<title>' + wrapped + '</title>',
    '<style>' + wrapped + '</style>',
    '<script>const sample = "' + start + '";</script>',
  ])
    assert.equal(stripAutoplayPreview(source), source);
  for (const invalid of [
    start + manifest,
    manifest + end,
    wrapped + wrapped,
    wrapped + manifest,
    start + '<script>ordinaryGameCode()</script>' + end,
    start + manifest + '<script>ordinaryGameCode()</script>' + end,
    start + manifest + '<script id="playable-autoplay-probe">probe()</script><script>play()</script>' + end,
    start + script({ version: 1, plans: [] }) + end,
    start + manifest.replace('"version"', 'version') + end,
    start + manifest.replace('<script ', '<script src="main.js" ') + end,
  ]) {
    assert.throws(() => stripAutoplayPreview(prefix + invalid));
    assert.throws(() => withAutoplayPreview(prefix + invalid, main));
  }
  for (const source of [1, null, '', 'x\0y', '</sCrIpT>', '<script>bad', '<!--', '-->', '中'.repeat(45000)])
    assert.throws(() => withAutoplayPreview(original, main, source));
});

test('byte stripping preserves the BOM, multibyte prefix and an opaque binary tail', () => {
  const source = original.replace('<html', '<!--测试--><html');
  const suffix = [255, 254, 0, 128];
  const bytes = (html) => new Uint8Array([...new TextEncoder().encode(html), ...suffix]);
  const preview = bytes(withAutoplayPreview(source, routed, probe));
  assert.deepEqual(stripAutoplayPreviewBytes(preview), bytes(source));
  const plain = bytes(source);
  assert.equal(stripAutoplayPreviewBytes(plain), plain);
  preview[preview.indexOf(230)] = 255;
  assert.throws(() => stripAutoplayPreviewBytes(preview), /UTF-8/);
});

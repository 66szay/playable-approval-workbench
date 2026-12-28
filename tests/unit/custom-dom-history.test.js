import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomAdapter } from '../../src/runtime/full/custom-adapter.js';
import { captureFrameIndex } from '../../src/runtime/full/frame-index.js';
import { elementIds } from '../../src/runtime/full/state-2d-ids.js';
import { createPresentationEdits } from '../../src/runtime/full/state-2d-edit.js';
import { hitsAt } from '../../src/timeline/inspection.js';
import { createSelection } from '../../src/runtime/full/selection.js';

const viewport = { width: 320, height: 640 };

function fixture(t) {
  const candidates = [];
  function element(localName, parentElement, attrs = {}) {
    const el = {
      localName,
      parentElement,
      attrs,
      classList: [],
      x: 0,
      y: 0,
      css: { transform: 'none', zIndex: 'auto' },
      getBoundingClientRect() {
        return { x: this.x, y: this.y, width: 32, height: 32 };
      },
      getAttribute: (name) => attrs[name] ?? null,
      matches: (selector) =>
        selector
          .split(',')
          .some(
            (part) => part === localName || (part.startsWith('[') && Object.hasOwn(attrs, part.slice(1, -1))),
          ),
      closest(selector) {
        return this.matches(selector) ? this : parentElement?.closest(selector);
      },
      contains(other) {
        return other === this || !!(other?.parentElement && this.contains(other.parentElement));
      },
    };
    return el;
  }
  const body = element('body');
  const tiles = element('div', body, { 'data-id': 'board' });
  body.querySelectorAll = () => candidates;
  const selectors = new Map([
    ['body', body],
    ['#tiles', tiles],
  ]);
  const entries = [
    { id: 'scene', name: 'Game', selector: 'body', visible: true },
    {
      id: 'tiles',
      parentId: 'scene',
      name: 'Pieces',
      path: 'Game/Pieces',
      visible: true,
      reviewState: { level: 2 },
    },
  ];
  const manifest = {
    localName: 'script',
    type: 'application/json',
    textContent: JSON.stringify({ version: 1, nodes: [{ id: 'tiles', selector: '#tiles' }] }),
  };
  const source = { nodes: () => entries, inspect: (id) => entries.find((n) => n.id === id) };
  const active = createCustomAdapter(source);
  globalThis.document = {
    body,
    getElementById: (id) => (id === 'playable-workbench' ? manifest : null),
    querySelector(selector) {
      if (selector === '[') throw new SyntaxError('invalid selector');
      return selectors.get(selector);
    },
  };
  globalThis.window = {
    __reviewDOMLayout: {
      domVisibility: (el) => ({ visible: !el.hidden, localVisible: !el.hidden, hiddenByParent: false }),
      readTransform: (el) => ({
        value: { position: [el.x, el.y, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      }),
      transformDom(el, values) {
        assert.ok(el.copy, 'the original game was modified');
        [el.x, el.y] = values.position;
      },
      setDomVisible(el, value) {
        assert.ok(el.copy, 'the original game was modified');
        el.hidden = !value;
      },
    },
  };
  globalThis.getComputedStyle = (el) => el.css;
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.getComputedStyle;
  });
  function piece(i) {
    const button = element('button', tiles, { 'data-id': String(i), 'aria-label': 'Tile ' + i });
    button.classList = ['piece'];
    button.x = (i % 8) * 32;
    button.y = Math.floor(i / 8) * 32;
    button.css.transform = 'matrix(1, 0, 0, 1, ' + button.x + ', ' + button.y + ')';
    const symbol = element('img', element('span', button));
    candidates.push(button, symbol);
    return button;
  }
  const capture = () => captureFrameIndex({ kind: 'custom', active }, viewport);
  return { body, tiles, active, entries, candidates, piece, element, capture, selectors, source };
}

test('a selector-backed custom board registers 80 independent pieces, not their decorative descendants', (t) => {
  const { body, tiles, active, candidates, piece, capture } = fixture(t);
  const buttons = Array.from({ length: 80 }, (_, i) => piece(i));
  const index = capture();
  assert.equal(index.partial, false);
  assert.equal(index.nodes.length, 82);
  assert.equal(elementIds.get(body), 'scene');
  assert.equal(elementIds.get(tiles), 'tiles');
  assert.equal(elementIds.get(candidates[1]), undefined);
  assert.deepEqual(index.nodes.find((n) => n.id === 'tiles').reviewState, { level: 2 });
  assert.equal(active.nodes().length, 2, 'historical rows must not enter the live manifest');
  const ids = buttons.map((el) => elementIds.get(el));
  assert.equal(new Set(ids).size, 80);
  const last = index.nodes.find((n) => n.id === ids.at(-1));
  assert.equal(last.parentId, 'tiles');
  assert.equal(last.kind, 'dom');
  assert.equal(last.name, 'Tile 79');
  assert.equal(last.path, 'Game/Pieces/Tile 79');
  assert.deepEqual(last.position, [224, 288, 0]);
  assert.deepEqual(last.bounds, { x: 224, y: 288, w: 32, h: 32 });
  const data = { ...viewport, objectData: JSON.stringify(index) };
  const view = { getBoundingClientRect: () => ({ ...viewport, x: 0, y: 0 }) };
  const edits = createPresentationEdits(data, view);
  const copy = { ...buttons.at(-1), copy: true };
  edits.register({ id: ids.at(-1), style: {} }, copy);
  assert.deepEqual(edits.ids(), [last.id]);
  assert.equal(edits.edit([{ id: last.id, position: [232, 288, 0] }]).nodes[0].bounds.x, 232);
  assert.equal(buttons.at(-1).x, 224);
  assert.equal(edits.edit([{ id: last.id, localVisible: false }]).nodes[0].visible, false);
  assert.equal(edits.edit([]).nodes[0].bounds.x, 224);
});

test('paused controls share history identity without changing the game, editing or registration', (t) => {
  const { active, tiles, capture, piece, source, candidates, element } = fixture(t);
  source.pick = () => 'tiles';
  source.transform = source.setVisible = () => assert.fail('attempted to edit an inferred object');
  const tile = piece(7);
  const effect = element('img', tiles, { 'data-id': 'spark' });
  effect.css.pointerEvents = 'none';
  candidates.push(effect);
  document.elementsFromPoint = () => [tile, tiles];
  const prior = capture();
  const id = elementIds.get(tile), fxId = elementIds.get(effect);
  assert.ok(fxId && prior.nodes.some(n => n.id === fxId));
  assert.deepEqual(active.treeNodes(false).map(n => n.id), ['scene', 'tiles']);
  active.pause(true);
  const tree = active.treeNodes(true);
  assert.deepEqual(tree.map(n => n.id), ['scene', 'tiles', id]);
  assert.equal(tree[2].liveControl, true);
  assert.equal(active.pickLive(230, 1), id);
  assert.equal(active.pick(230, 1), 'tiles');
  assert.equal(source.nodes().length, 2);
  assert.equal(active.nodes().length, 2);
  assert.equal(elementIds.get(effect), fxId);
  const node = active.inspect(id);
  assert.deepEqual(node.bounds, { x:224, y:0, w:32, h:32 });
  assert.equal(node.position, undefined);
  assert.equal(node.gizmo, undefined);
  assert.equal(node.name, 'Tile 7');
  assert.equal(active.preview(id).id, id);
  assert.equal(active.visibilityReader()(id).visible, true);
  assert.throws(() => active.transform(id, {}), /仅可批注/);
  assert.throws(() => active.setVisible(id, false), /仅可批注/);
  tile.attrs['data-id'] = '8';
  assert.equal(active.pickLive(230, 1), 'tiles');
  assert.equal(active.inspect(id), null);
  const next = active.treeNodes(true)[2];
  assert.notEqual(next.id, id);
  assert.equal(elementIds.get(tile), id);
  assert.ok(capture().nodes.some(n => n.id === next.id));
  active.pause(false);
  assert.equal(active.pickLive(230, 1), 'tiles');
  assert.deepEqual(active.treeNodes(false).map(n => n.id), ['scene', 'tiles']);
});

test('Alt cycles only real DOM hits without displacing opaque custom or world picks', (t) => {
  const { active, body, tiles, entries, piece, source, selectors, element } = fixture(t);
  const tile = piece(0), shade = element('div', body), fx = element('div', body);
  fx.css.pointerEvents = 'none';
  selectors.set('#fx', fx);
  selectors.set('#shade', shade);
  entries.push({id:'fx', selector:'#fx', visible:true}, {id:'shade', selector:'#shade', visible:true});
  entries.push({id:'model', renderer:'webgl', visible:true});
  let target = 'shade';
  source.pick = () => target;
  document.elementsFromPoint = () => [fx, shade, tile, tiles, body];
  const id = active.treeNodes(true).find(n => n.liveControl).id;
  const scene = {kind:'custom', worldAvailable:false, active};
  const clock = {paused:true}, events = [];
  const selection = createSelection({scene,clock,send:(type, p) => events.push(p.id)});
  selection.choose(2, 2, {});
  for (let i = 0; i < 4; i++) selection.choose(2, 2, {altKey:true});
  assert.deepEqual(events, ['shade', id, 'tiles', 'scene', 'shade']);
  target = 'fx';
  assert.equal(active.pickLive(2,2), 'shade');
  target = 'model';
  assert.equal(active.pickLive(2,2,true), 'model');
  target = 'shade';
  scene.worldAvailable = true;
  selection.choose(2,2,{altKey:true});
  assert.equal(events.at(-1), 'shade');
  scene.worldAvailable = false;
  clock.paused = false;
  selection.choose(2,2,{altKey:true});
  assert.equal(events.at(-1), 'shade');
});

test('bottom custom DOM hits exclude wrappers, hidden controls and pass-through decorations', (t) => {
  const { active, body, tiles, entries, piece, source, selectors, element } = fixture(t);
  const front = piece(0), back = piece(1), fx = element('div', body);
  back.x = 0;
  fx.css.pointerEvents = 'none';
  selectors.set('#fx', fx);
  entries.push({ id: 'fx', selector: '#fx', visible: true });
  source.pick = () => 'tiles';
  document.elementsFromPoint = () => [fx, front, front, back, tiles, body];
  const [a, b] = active.treeNodes(true).filter((n) => n.liveControl).map((n) => n.id);
  assert.equal(active.pickLive(2, 2), a);
  assert.deepEqual(active.pickAll(2, 2), [a, b]);
  assert.deepEqual(active.pickAll(2, 2, true), [a, b, 'tiles', 'scene']);
  back.hidden = true;
  assert.deepEqual(active.pickAll(2, 2), [a]);
  front.attrs['data-id'] = 'recycled';
  assert.deepEqual(active.pickAll(2, 2), ['tiles']);
  entries[1].visible = false;
  assert.deepEqual(active.pickAll(2, 2), []);
});

test('custom hit stacks accept precise hits or supplement a front hit with visible projected bounds', (t) => {
  const { active, source, entries } = fixture(t);
  const bounds = { x: 2, y: 2, w: 20, h: 24 };
  entries.splice(0, entries.length,
    { id: 'root', visible: true, bounds },
    { id: 0, parentId: 'root', visible: true },
    { id: 'hidden', visible: false },
    { id: 'hidden-child', parentId: 'hidden', visible: true, bounds },
    { id: 'middle', visible: true, bounds },
    { id: 'front', visible: true, bounds },
    { id: 'stale', visible: true },
  );
  source.pick = () => 'front';
  source.inspect = (id) => {
    if (id === 'stale') throw Error('stale');
    return { id, bounds };
  };
  assert.deepEqual(active.pickAll(2, 2), ['front', 'middle', 0]);
  assert.deepEqual(active.pickAll(22, 2), ['front']);
  source.pickAll = () => ['front', 'hidden-child', 'front', { id: 0 }, 'missing'];
  assert.deepEqual(active.pickAll(2, 2), ['front', 0]);
  source.pickAll = () => [];
  assert.deepEqual(active.pickAll(2, 2), []);
  source.pickAll = () => { throw Error('unsupported'); };
  assert.deepEqual(active.pickAll(2, 2), ['front', 'middle', 0]);
});

test('pointer-transparent overlays keep their bounds and tree position behind interactive hits', (t) => {
  const { body, entries, candidates, piece, element, selectors, capture } = fixture(t);
  const tile = piece(0);
  const effect = element('div', body);
  effect.css.pointerEvents = 'none';
  selectors.set('#fx', effect);
  entries.push({ id: 'fx', parentId: 'scene', selector: '#fx', visible: true });
  const spark = element('img', effect);
  spark.css.pointerEvents = 'none';
  spark.css.zIndex = '100';
  candidates.push(spark);
  const first = capture();
  const atTile = (index) => hitsAt(index, { x: 16, y: 16 }).map((n) => n.id);
  const tileId = elementIds.get(tile),
    sparkId = elementIds.get(spark);
  assert.deepEqual(atTile(first), [tileId, 'tiles', 'scene', sparkId, 'fx']);
  const fx = first.nodes.find((n) => n.id === 'fx');
  assert.equal(fx.passThrough, true);
  assert.equal(fx.treeOrder, 2);
  assert.equal(fx.parentId, 'scene');
  assert.equal(first.nodes.find((n) => n.id === sparkId).parentId, 'fx');
  assert.deepEqual(fx.position, [0, 0, 0]);
  assert.equal(first.partial, false);

  // A child can opt back into hit testing without changing its parent.
  spark.css.pointerEvents = 'auto';
  assert.deepEqual(atTile(capture()), [sparkId, tileId, 'tiles', 'scene', 'fx']);
  assert.equal(atTile(first)[0], tileId);
  effect.css.pointerEvents = 'auto';
  assert.deepEqual(atTile(capture()), [sparkId, 'fx', tileId, 'tiles', 'scene']);
});

test('IDs survive movement and reordering, but do not follow a replaced element or a reused data-id', (t) => {
  const { candidates, piece, capture } = fixture(t);
  const a = piece(0),
    b = piece(1);
  a.css.zIndex = '5';
  const before = capture(),
    idA = elementIds.get(a),
    idB = elementIds.get(b);
  assert.equal(before.nodes.at(-1).id, idA);
  a.x = 40;
  a.attrs['aria-label'] = 'Moved';
  candidates.reverse();
  const moved = capture();
  assert.equal(elementIds.get(a), idA);
  assert.equal(elementIds.get(b), idB);
  assert.equal(moved.nodes.at(-1).position[0], 40);
  assert.equal(before.nodes.at(-1).name, 'Tile 0');
  candidates.length = 0;
  const replacement = piece(0);
  candidates.push(b);
  b.attrs['data-id'] = '22';
  const next = capture();
  assert.notEqual(elementIds.get(replacement), idA);
  assert.notEqual(elementIds.get(b), idB);
  assert.ok(!next.nodes.some((n) => n.id === idA || n.id === idB));
  assert.equal(elementIds.get(a), undefined);
});

test('selectors rebind only to current elements and malformed or private bindings stay unregistered', (t) => {
  const { body, tiles, entries, element, capture, selectors } = fixture(t);
  const input = element('input', body);
  selectors.set('#private', input);
  entries.push(
    { id: 'private', selector: '#private', kind: 'custom', visible: true },
    { id: 'invalid', selector: '[', kind: 'custom', visible: true },
  );
  const first = capture();
  assert.equal(elementIds.get(input), undefined);
  assert.equal(first.nodes.find((n) => n.id === 'private').kind, 'custom');
  assert.equal(first.nodes.find((n) => n.id === 'invalid').kind, 'custom');
  const replacement = element('section', body);
  selectors.set('#tiles', replacement);
  capture();
  assert.equal(elementIds.get(tiles), undefined);
  assert.equal(elementIds.get(replacement), 'tiles');
});

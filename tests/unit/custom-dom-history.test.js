import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomAdapter } from '../../src/runtime/full/custom-adapter.js';
import { captureFrameIndex } from '../../src/runtime/full/frame-index.js';
import { elementIds } from '../../src/runtime/full/state-2d-ids.js';
import { createPresentationEdits } from '../../src/runtime/full/state-2d-edit.js';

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
  return { body, tiles, active, entries, candidates, piece, element, capture, selectors };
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

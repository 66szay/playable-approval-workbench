import assert from 'node:assert/strict';
import test from 'node:test';
import { createState2D } from '../../src/runtime/full/state-2d.js';

test('thumbnail and attachment share repeated inline bitmaps within each SVG only', async (t) => {
  const snapshots = [];
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.style = {
        setProperty(key, value) {
          this[key] = value;
        },
      };
    }
    append(child) {
      this.children.push(child);
    }
    querySelector(tag) {
      return this.children.find((child) => child.tag === tag || child.querySelector(tag));
    }
    querySelectorAll(tag) {
      assert.equal(this.querySelector(tag), undefined);
      return [];
    }
  }
  class Canvas extends Element {
    constructor() {
      super('canvas');
    }
    getContext() {
      return { fillRect() {}, drawImage() {} };
    }
    transferToImageBitmap() {
      return {};
    }
    convertToBlob() {
      return new Blob(['png'], { type: 'image/png' });
    }
  }
  const globals = {
    window: {},
    document: { createElement: (tag) => (tag === 'canvas' ? new Canvas() : new Element(tag)) },
    OffscreenCanvas: Canvas,
    XMLSerializer: class {
      serializeToString(el) {
        snapshots.push(el);
        return '';
      }
    },
    Image: class {
      async decode() {}
    },
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) delete globalThis[key];
  });

  const bitmap = (c) => 'url("data:image/webp;base64,' + c.repeat(4096) + '")';
  const a = bitmap('a'),
    b = bitmap('b'),
    c = bitmap('c');
  const layer = (backgroundImage, children = []) => ({
    tag: 'div',
    style: Object.freeze({ backgroundImage }),
    children,
  });
  const tint = 'linear-gradient(rgba(1, 2, 3, 0.2), rgb(6, 7, 8) 70%)';
  const body = layer(c, [
    layer(a),
    layer(b + ', ' + a, [layer(b)]),
    layer('linear-gradient(red, blue)'),
    layer(tint + ', ' + a),
    { ...layer('none'), source: { src: 'data:image/webp;base64,AAAA' } },
  ]);
  const state = { body, width: 40, height: 40 };
  const driver = createState2D();
  assert.ok(await driver.preview(state, 20, 20));
  assert.equal((await driver.attachment(state)).surface, 'state-2d');
  assert.equal(snapshots.length, 2);
  for (const root of snapshots) {
    const [one, two, gradient] = root.children;
    assert.equal(root.style['--review-bg-0'], a);
    assert.equal(root.style['--review-bg-1'], b);
    assert.equal(one.style.backgroundImage, 'var(--review-bg-0)');
    assert.equal(two.style.backgroundImage, 'var(--review-bg-1), var(--review-bg-0)');
    assert.equal(two.children[0].style.backgroundImage, 'var(--review-bg-1)');
    assert.equal(gradient.style.backgroundImage, 'linear-gradient(red, blue)');
    assert.equal(root.children[3].style.backgroundImage, tint + ', var(--review-bg-0)');
  }
  // The thumbnail paints image layers separately. Its transparent placeholder
  // must not pull an unused texture into the serialized SVG.
  assert.equal(snapshots[0].style.backgroundImage, 'none');
  assert.equal(snapshots[0].style['--review-bg-2'], undefined);
  assert.equal(snapshots[1].style.backgroundImage, 'var(--review-bg-2)');
  assert.equal(snapshots[1].style['--review-bg-2'], c);
  assert.equal(body.style.backgroundImage, c);
});

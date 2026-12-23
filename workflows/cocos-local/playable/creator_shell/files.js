// SystemJS still resolves real module names. Only browser I/O sees in-memory URLs.
window.__creatorFilesReady = (async function () {
  'use strict';
  // srcdoc and blob frames do not have a hierarchical location for SystemJS.
  // Use a private URL namespace there, without opening a connection.
  if (!/^(file:|https?:)$/.test(location.protocol) && !document.querySelector('base[href]')) {
    const element = document.createElement('base');
    element.href = 'https://creator-preview.invalid/';
    document.head.prepend(element);
  }
  const base = new URL('.', document.baseURI).href;
  const read = id => {
    const el = document.getElementById(id);
    el.remove();
    return el.textContent;
  };
  const index = JSON.parse(read('creator-files'));
  function decode(text) {
    const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;.=>?@^_\x60{|}~';
    const digits = new Uint8Array(128).fill(255);
    for (let i = 0; i < alphabet.length; i++) digits[alphabet.charCodeAt(i)] = i;
    const bytes = new Uint8Array(Math.ceil(index.bytes / 4) * 4);
    if (text.length !== bytes.length / 4 * 5) throw Error('Creator 内嵌资源长度不符');
    const view = new DataView(bytes.buffer);
    for (let i = 0, offset = 0; i < text.length; offset += 4) {
      let value = 0;
      for (let j = 0; j < 5; j++) {
        const digit = digits[text.charCodeAt(i++)];
        if (!(digit < 85)) throw Error('Creator 资源编码无效');
        value = value * 85 + digit;
      }
      view.setUint32(offset, value);
    }
    return bytes.subarray(0, index.bytes);
  }
  if (!window.DecompressionStream) throw Error('Creator 离线预览需要支持 gzip 解压的浏览器');
  const input = new Blob([decode(read('creator-bytes'))]).stream();
  const raw = await new Response(input.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  if (raw.byteLength !== index.expanded) throw Error('Creator 资源解压不完整');

  const cache = new Map();
  function local(input) {
    if (input instanceof URL) input = input.href;
    if (typeof input !== 'string' || /^(data|blob):/i.test(input)) return input;
    let name;
    try {
      const url = new URL(input, base);
      url.hash = url.search = '';
      if (!url.href.startsWith(base)) return input;
      name = decodeURIComponent(url.href.slice(base.length));
    } catch { return input; }
    if (Object.hasOwn(index.aliases, name)) name = index.aliases[name];
    if (!Object.hasOwn(index.resources, name)) return input;
    const item = index.resources[name];
    if (typeof item === 'string') return item;
    if (!cache.has(name)) {
      const [offset, size, type] = item;
      const blob = new Blob([new Uint8Array(raw, offset, size)], {type});
      cache.set(name, URL.createObjectURL(blob));
    }
    return cache.get(name);
  }

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...options) {
    return open.call(this, method, local(url), ...options);
  };
  const fetch = window.fetch;
  window.fetch = function (input, init) {
    if (input instanceof Request) {
      const mapped = local(input.url);
      if (mapped !== input.url) input = new Request(mapped, input);
    } else input = local(input);
    return fetch.call(this, input, init);
  };

  for (const type of [HTMLScriptElement, HTMLImageElement, HTMLMediaElement, HTMLSourceElement]) {
    const element = type.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(element, 'src');
    if (!descriptor?.set) continue;
    Object.defineProperty(element, 'src', {
      ...descriptor, set(url) { descriptor.set.call(this, local(url)); }
    });
    const set = element.setAttribute;
    element.setAttribute = function (name, value) {
      return set.call(this, name, name.toLowerCase() === 'src' ? local(value) : value);
    };
  }
  // Creator's font downloader inserts a style node containing a relative @font-face.
  const text = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  Object.defineProperty(HTMLStyleElement.prototype, 'textContent', {
    ...text, set(css) {
      if (typeof css === 'string' && /@font-face/i.test(css))
        css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (all, quote, url) => {
          const mapped = local(url);
          return mapped === url ? all : 'url("' + mapped + '")';
        });
      text.set.call(this, css);
    }
  });
})();

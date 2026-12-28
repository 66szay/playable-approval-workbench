// Entry point for the local service's isolated, offline browser page only.
import { prepareReference } from '../source/preview.js';
import { decodeHtmlSource } from './html-source.js';
import { coverCanvas } from './local-cover.js';

async function read(path) {
  const response = await fetch(path, { credentials: 'omit', redirect: 'error', cache: 'no-store' });
  if (!response.ok) throw Error('封面所需的文件不可用。');
  return response.blob();
}

async function render({ name, dependencies = [] }) {
  // The service already scoped the sidecars to this directory. No local
  // paths are exposed to the page, and only referenced IDs are fetched.
  const canvas = await coverCanvas({
    item: { id: 'asset', path: name, name },
    items: dependencies.map(({ id, name }) => ({ id, name, path: name })),
    read: (id) => read(id === 'asset' ? '/asset' : '/deps/' + encodeURIComponent(id)),
  });
  return canvas.toDataURL('image/webp', 0.86);
}

window.referenceCover = {
  html: (buffer) => prepareReference(decodeHtmlSource(new Uint8Array(buffer)).text),
  render,
};

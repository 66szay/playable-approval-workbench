import { isStageLink, stageLinkHint } from '../source/stages.js';

const decode = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);

function extractHTML(bytes) {
  let total = 0, hasLink = false;
  const zip = fflate.unzipSync(new Uint8Array(bytes), {
    filter(entry) {
      if (!/\.html?$/i.test(entry.name) || entry.name.startsWith('__MACOSX/')) return false;
      if (isStageLink(entry.name)) {
        hasLink = true;
        return false;
      }
      total += entry.originalSize;
      if (total > 150 * 1024 * 1024) throw Error('ZIP 中的 HTML 超过 150 MB，请分批添加');
      return true;
    },
  });
  const entries = Object.entries(zip);
  if (!entries.length) throw Error(hasLink ? stageLinkHint : 'ZIP 中没有 HTML');
  const games = entries.filter(([path, data]) => !isStageLink(path, data));
  if (!games.length) throw Error(stageLinkHint);
  return games;
}

export async function readPackages(files, existing) {
  const names = new Map(existing.map((item) => [item.name.toLowerCase(), item]));
  const added = [],
    errors = [];
  function add(path, bytes) {
    const originalName = path.split(/[\\/]/).pop();
    const html = decode(bytes);
    let name = originalName;
    for (let i = 2; names.has(name.toLowerCase()); i++) {
      if (names.get(name.toLowerCase()).originalHTML === html)
        return errors.push(originalName + ' 重名且内容相同，已复用');
      name = originalName.replace(/(\.html?)$/i, ' (' + i + ')$1');
    }
    if (!/<[a-z][\s\S]*>/i.test(html)) return errors.push(name + ' 内容无效');
    const item = { name, html, originalHTML: html, originalName, path };
    names.set(name.toLowerCase(), item);
    added.push(item);
  }
  for (const file of files) {
    try {
      if (isStageLink(file.webkitRelativePath || file.name)) {
        if (files.length === 1) errors.push(stageLinkHint);
        continue;
      }
      if (/\.html?$/i.test(file.name)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!isStageLink(file.name, bytes)) add(file.webkitRelativePath || file.name, bytes);
        else if (files.length === 1) errors.push(stageLinkHint);
      } else if (/\.zip$/i.test(file.name)) {
        for (const [path, bytes] of extractHTML(await file.arrayBuffer())) add(file.name + '!' + path, bytes);
      }
    } catch (error) {
      errors.push(file.name + ' · ' + error.message);
    }
  }
  return { added, errors };
}

async function collect(entry, files) {
  if (entry.isFile) {
    files.push(await new Promise((ok, fail) => entry.file(ok, fail)));
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    for (;;) {
      const children = await new Promise((ok, fail) => reader.readEntries(ok, fail));
      if (!children.length) break;
      for (const child of children) await collect(child, files);
    }
  }
}

export function bindInputs($, run, add, addProfile) {
  const drop = $('drop');
  drop.ondragover = (event) => {
    event.preventDefault();
    event.stopPropagation();
    drop.classList.add('over');
  };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (event) => {
    event.preventDefault();
    event.stopPropagation();
    drop.classList.remove('over');
    const roots = Array.from(event.dataTransfer.items, (i) => i.webkitGetAsEntry?.()).filter(Boolean);
    const files = roots.length ? [] : Array.from(event.dataTransfer.files);
    run(async () => {
      for (const root of roots) await collect(root, files);
      await add(files);
    });
  };
  for (const [button, input] of [
    ['folder', 'dir'],
    ['add', 'files'],
    ['import', 'profile'],
  ]) {
    $(button).onclick = () => $(input).click();
    $(input).onchange = (event) => {
      const files = Array.from(event.target.files);
      event.target.value = '';
      if (files.length)
        run(async () => {
          if (input === 'profile') addProfile(JSON.parse(await files[0].text()));
          else await add(files);
        });
    };
  }
}

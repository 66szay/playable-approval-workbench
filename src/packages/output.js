export const stem = (name) => name.replace(/\.html?$/i, '');
export const safeName = (name) =>
  name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+|[ .]+$/g, '')
    .slice(0, 120) || '试玩';

function download(name, blob) {
  const a = document.createElement('a');
  a.download = name;
  a.href = URL.createObjectURL(blob);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}

export function downloadJSON(name, data) {
  download(name, new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
}

// Call inside the user's click, before any asynchronous snapshot or validation.
export function chooseTarget(name, multi) {
  return window.showSaveFilePicker({
    suggestedName: name + (multi ? '.zip' : '.html'),
    types: [
      multi
        ? { description: '试玩包 ZIP', accept: { 'application/zip': ['.zip'] } }
        : { description: '单文件试玩 HTML', accept: { 'text/html': ['.html', '.htm'] } },
    ],
  });
}

function archive(results) {
  const zip = Object.create(null);
  const enc = new TextEncoder();
  for (const [item, html] of results) {
    const key = safeName(stem(item.name)) + '.html';
    if (Object.hasOwn(zip, key)) throw Error('输出文件重名 · ' + key);
    zip[key] = enc.encode(html);
  }
  return new Blob([fflate.zipSync(zip, { level: 6 })], { type: 'application/zip' });
}

export async function saveBatch(name, results, handle) {
  const multi = results.size > 1;
  const blob = multi
    ? archive(results)
    : new Blob([results.values().next().value], { type: 'text/html;charset=utf-8' });
  if (!handle) return download(name + (multi ? '.zip' : '.html'), blob);
  if (!(multi ? /\.zip$/i : /\.html?$/i).test(handle.name)) throw Error('目标文件扩展名不匹配');
  const writer = await handle.createWritable();
  try {
    await writer.write(blob);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

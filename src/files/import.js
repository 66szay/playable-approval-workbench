import { isStageLink, stageLinkHint } from '../source/stages.js';

// Pick and drop use the same reader in both editions, including multi-entry ZIPs.
export const createPlayableImporter = (loadSource, toast, intercept) => {
  const $ = (id) => document.getElementById(id);
  let importTicket = 0;
  async function importFile(file) {
    if (!file) return;
    const ticket = ++importTicket;
    try {
      if (isStageLink(file.name)) return toast(stageLinkHint);
      if (intercept?.(file)) return;
      let bytes = new Uint8Array(await file.arrayBuffer()),
        name = file.name,
        entry = 'index.html';
      if (ticket !== importTicket) return;
      if (/\.zip$/i.test(name)) {
        const entries = fflate.unzipSync(bytes, {
          filter: (entry) => /\.html?$/i.test(entry.name) && !entry.name.startsWith('__MACOSX/'),
        });
        const paths = Object.keys(entries).filter((path) => !isStageLink(path, entries[path]));
        if (!paths.length && Object.keys(entries).length) throw Error(stageLinkHint);
        if (!paths.length) throw Error('包内没有 HTML；资源 ZIP 请在「换皮资产」页导入');
        let selectedPath = paths[0];
        if (paths.length > 1) {
          const dialog = $('zip-entries'),
            selector = $('zip-entry');
          selector.replaceChildren(...paths.map((p) => new Option(p, p)));
          dialog.returnValue = '';
          dialog.showModal();
          await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
          if (dialog.returnValue !== 'open') return;
          selectedPath = selector.value;
        }
        entry = selectedPath;
        name = selectedPath.split('/').pop();
        bytes = entries[selectedPath];
      }
      if (ticket === importTicket)
        await loadSource(bytes, name, 'import', {
          entry,
          sourcePath: file.name === name ? name : file.name + '!' + entry,
        });
    } catch (err) {
      if (ticket === importTicket) toast('导入失败 · ' + err.message);
    }
  }
  // A delayed file read must not reopen a package after a close or restart.
  importFile.cancel = () => ++importTicket;
  return importFile;
};

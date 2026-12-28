// Keep dropped playables on the same import path as the native file picker.
export const mountReviewFileDrop = function (importFile, toast, projectDrop) {
  const workspace = document.querySelector('.workspace');
  const hint = document.createElement('div');
  hint.id = 'file-drop-hint';
  hint.hidden = true;
  hint.textContent = '松开以导入试玩';
  workspace.append(hint);
  let previewPort = null;
  const playable = (file) => /\.(?:html?|zip)$/i.test(file?.name || '');
  const assetCard = '.asset-card,.model-card[data-asset-path]';
  const fileDrag = (event) => event.dataTransfer?.types.includes('Files');
  function highlight(visible) {
    hint.hidden = !visible;
    workspace.classList.toggle('file-dragging', visible);
  }
  function open(files) {
    highlight(false);
    if (document.querySelector('dialog[open]')) return;
    if (files?.length !== 1) return toast('请每次拖入一个 HTML 或 ZIP 文件');
    if (!playable(files[0])) return toast('请选择 .html、.htm 或 .zip 格式的试玩文件');
    importFile(files[0]);
  }
  function hover(event) {
    if (!fileDrag(event) || event.target.closest?.('#pkg-drop')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    highlight(!event.target.closest?.(assetCard + ',dialog,#co-chat') && !document.querySelector('dialog[open]'));
  }
  window.addEventListener('dragenter', hover);
  window.addEventListener('dragover', hover);
  window.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) highlight(false);
  });
  window.addEventListener('dragend', () => highlight(false));
  window.addEventListener(
    'drop',
    (event) => {
      if (!fileDrag(event) || event.target.closest?.('#pkg-drop,#knowledge,#pj-dialog,#co-reference-library')) return;
      const files = event.dataTransfer.files;
      highlight(false);
      // Chat handles its own file references, including HTML source attachments.
      if (event.target.closest?.('#co-chat')) return;
      // Media dropped on a resource card belongs to that card's replacement handler.
      if (event.target.closest?.(assetCard) && !playable(files[0])) return;
      event.preventDefault();
      event.stopPropagation();
      if (
        projectDrop &&
        !document.querySelector('dialog[open]') &&
        (event.dataTransfer.items[0]?.webkitGetAsEntry?.()?.isDirectory ||
          (files.length > 1 && [...files].every(playable) && document.body.hasAttribute('data-launch')))
      )
        return projectDrop(event.dataTransfer);
      open(files);
    },
    true,
  );
  return {
    connect(port) {
      if (previewPort || !port) {
        port?.close();
        return;
      }
      previewPort = port;
      port.onmessage = ({ data }) => {
        if (previewPort !== port) return;
        if (data.type === 'drop') open(data.files);
        else highlight(data.type === 'enter' && !document.querySelector('dialog[open]'));
      };
    },
    reset() {
      previewPort?.close();
      previewPort = null;
      highlight(false);
    },
  };
};

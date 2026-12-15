// The workbench and sandbox have separate focus and keyboard event paths.
// Install before gameplay handlers so pressing P never also triggers gameplay.
export function bindPauseKey(toggle) {
  let held = false;
  const capture = (event) => {
    if (!event.isTrusted || (event.code !== 'KeyP' && event.key?.toLowerCase() !== 'p')) return;
    if (event.type === 'keyup') {
      if (!held) return;
      held = false;
    } else {
      const target = event.composedPath()[0];
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        target?.isContentEditable ||
        target?.closest?.('input:not([type=range],[type=checkbox]),textarea,select,[role=textbox]') ||
        document.querySelector('dialog[open]')
      )
        return;
      if (!event.repeat) {
        if (toggle() === false) return;
        held = true;
      }
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener('keydown', capture, true);
  window.addEventListener('keyup', capture, true);
  window.addEventListener('blur', () => (held = false));
}

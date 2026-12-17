import { $, say } from '../ui/dom.js';
export function createQueue(current, toast, changed) {
  function queue(fn, where) {
    const s = current();
    if (!s) return;
    // Serialize commits, imports, reloads and exports for this source file.
    const sequence = s.sequence;
    sequence.tail = sequence.tail
      .then(async () => {
        if (current()?.sequence === sequence) {
          await fn(current());
          if (current()?.sequence === sequence) changed?.();
        }
      })
      .catch((e) => {
        if (current()?.sequence !== sequence || e.name === 'AbortError') return;
        toast(e.message);
        if (where) say(where, e.message);
      });
    return sequence.tail;
  }
  function action(id, fn, where) {
    $(id).onclick = () => queue(fn, where);
  }
  function fileChange(id, fn, where) {
    $(id).onchange = (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) queue((s) => fn(s, file), where);
    };
  }
  return { queue, action, fileChange };
}

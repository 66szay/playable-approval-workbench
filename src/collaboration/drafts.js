// A tab owns its unsent input even before Codex assigns a thread ID. Keep
// objects stable so a late receipt can commit to its original draft.
export function createDrafts(create, dispose = () => {}) {
  const unbound = Symbol();
  const slots = new Map();
  let active;
  function reset() {
    active = unbound;
    slots.set(active, create());
  }
  reset();
  return {
    get current() {
      return slots.get(active);
    },
    get: (tabId) => slots.get(tabId),
    values: () => slots.values(),
    activate(tabId) {
      if (active === tabId) return false;
      if (active === unbound) {
        // Notes can arrive while the project is still connecting.
        if (slots.has(tabId)) dispose(slots.get(unbound));
        else slots.set(tabId, slots.get(unbound));
        slots.delete(unbound);
      } else if (!slots.has(tabId)) slots.set(tabId, create());
      active = tabId;
      return true;
    },
    drop(tabId) {
      if (!slots.has(tabId)) return false;
      dispose(slots.get(tabId));
      slots.delete(tabId);
      if (active !== tabId) return false;
      reset();
      return true;
    },
    clear() {
      for (const draft of slots.values()) dispose(draft);
      slots.clear();
      reset();
    },
  };
}

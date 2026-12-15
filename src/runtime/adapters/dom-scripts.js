// Report directly bound element handlers. Delegated/global code has no unique
// target element. Keep the native listener and its identity intact.
(() => {
  const registrations = new WeakMap();
  const add = Element.prototype.addEventListener;
  const remove = Element.prototype.removeEventListener;
  const capture = (options) => (typeof options === 'boolean' ? options : !!options?.capture);
  Element.prototype.addEventListener = function (type, listener, options) {
    const result = add.apply(this, arguments);
    if (
      typeof WeakRef !== 'function' ||
      !listener ||
      (typeof listener !== 'function' && typeof listener !== 'object') ||
      options?.signal?.aborted
    )
      return result;
    const rows = registrations.get(this) || [];
    const capturing = capture(options);
    if (
      !rows.some((row) => row.type === type && row.capture === capturing && row.listener.deref() === listener)
    ) {
      const row = { type, capture: capturing, listener: new WeakRef(listener), signal: options?.signal };
      rows.push(row);
      registrations.set(this, rows);
      // A once-listener unregisters after dispatch. This passive observer has no
      // access to the event payload and never calls the game's listener.
      if (options?.once) {
        row.cleanup = () => {
          const i = rows.indexOf(row);
          if (i >= 0) rows.splice(i, 1);
        };
        add.call(this, type, row.cleanup, {
          capture: capturing,
          once: true,
          passive: true,
          signal: options.signal,
        });
      }
    }
    return result;
  };
  Element.prototype.removeEventListener = function (type, listener, options) {
    const result = remove.apply(this, arguments);
    const rows = registrations.get(this);
    if (rows) {
      const index = rows.findIndex(
        (row) => row.type === type && row.capture === capture(options) && row.listener.deref() === listener,
      );
      if (index >= 0) {
        const [row] = rows.splice(index, 1);
        if (row.cleanup) remove.call(this, type, row.cleanup, row.capture);
      }
    }
    return result;
  };
  const known = new Set();
  for (let p = HTMLElement.prototype; p; p = Object.getPrototypeOf(p)) {
    for (const key of Object.getOwnPropertyNames(p)) if (/^on[a-z]/.test(key)) known.add(key);
  }
  window.reviewDOMScripts = (element) => {
    const names = new Set();
    for (const row of registrations.get(element) || []) {
      if (!row.signal?.aborted && row.listener.deref()) names.add(row.type);
    }
    for (const attribute of element.getAttributeNames())
      if (/^on[a-z]/i.test(attribute)) names.add(attribute.slice(2));
    for (const key of known) {
      try {
        if (typeof element[key] === 'function') names.add(key.slice(2));
      } catch {}
    }
    return Array.from(names);
  };
})();

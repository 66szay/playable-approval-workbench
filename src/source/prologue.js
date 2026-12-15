// Only inject into the document prologue, never into text inside a script.
export const prologue =
  /^\uFEFF?(?:(?:\s+)|(?:<!--[\s\S]*?-->)|(?:<!doctype\b[^>]*>))*(?:<html(?:\s[^>]*)?>\s*)?(?:(?:<!--[\s\S]*?-->)\s*)*(?:<head(?:\s[^>]*)?>)?/i;

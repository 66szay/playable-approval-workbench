// Only inject into the document prologue, never into text inside a script.
export const prologue =
  /^\uFEFF?(?:(?:\s+)|(?:<!--(?!wb-autoplay:start-->)[\s\S]*?-->)|(?:<!doctype\b[^>]*>))*(?:<html(?:\s[^>]*)?>\s*)?(?:(?:<!--(?!wb-autoplay:start-->)[\s\S]*?-->)\s*)*(?:<head(?:\s[^>]*)?>)?/i;

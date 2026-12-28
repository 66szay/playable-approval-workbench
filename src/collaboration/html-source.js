// Source previews only. Packed playables may embed binary data directly in
// script elements, so this decoded prefix must never replace the original.
function declaredEncoding(bytes) {
  const [a, b, c, d] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return 'utf-8';
  if (a === 0xff && b === 0xfe) return 'utf-16le';
  if (a === 0xfe && b === 0xff) return 'utf-16be';
  // UTF-16 without a BOM typically starts with two ASCII code units.
  if (a && b === 0 && c && d === 0) return 'utf-16le';
  if (a === 0 && b && c === 0 && d) return 'utf-16be';

  const head = new TextDecoder().decode(bytes.subarray(0, 4096)).replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const label = head.match(/<meta\b[^>]*?[\s;]charset\s*=\s*["']?\s*([\w.:-]+)/i)?.[1];
  // A declaration readable as ASCII is not itself a UTF-16 byte stream.
  return /^utf-16(?:be|le)?$/i.test(label) ? 'utf-8' : label;
}

export function decodeHtmlSource(bytes, truncated = false) {
  const declared = declaredEncoding(bytes);
  // A clipped prefix can end inside a character. Ignore only that unfinished
  // sequence when testing undeclared encodings.
  for (const label of [declared, 'utf-8', 'gb18030']) {
    if (!label) continue;
    try {
      const decoder = new TextDecoder(label, { fatal: label !== declared });
      return { encoding: decoder.encoding, text: decoder.decode(bytes, { stream: truncated }) };
    } catch {
      // Unsupported declaration or invalid byte sequence. Try the next label.
    }
  }
  const decoder = new TextDecoder('windows-1252');
  return { encoding: decoder.encoding, text: decoder.decode(bytes) };
}

// Packed playables can contain opaque bytes after the first tag.
export function hasHtmlHeader(bytes) {
  const head = bytes.subarray(0, 64 * 1024);
  const { text } = decodeHtmlSource(head, head.length < bytes.length);
  return /^[^\x00-\x08\x0b\x0e-\x1f]*?<(?:!doctype\s+html|[a-z][\w:-]*)[\s>]/i.test(text);
}

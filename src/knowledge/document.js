// Render a small, non-interactive Markdown subset. Text is never interpreted
// as HTML and documents cannot navigate, embed media or make requests.
export function excerpt(text, entry) {
  const body = text.replace(/^---\s*[\r\n][\s\S]*?[\r\n]---\s*/, '');
  const id = entry.case?.card?.split?.('#')[1];
  if (!id) return body;
  const token = '<a id="' + id + '"></a>';
  const start = body.indexOf(token);
  if (start < 0) return body;
  const end = body.indexOf('<a id="', start + token.length);
  return body.slice(start + token.length, end < 0 ? undefined : end).trim();
}

function inline(parent, text) {
  // Capture only short, well-formed labels. The raw document remains available.
  for (const t of text.split(
    /(\x60[^\x60\n]{1,250}\x60|\*\*[^*\n]{1,450}\*\*|!?\[[^\]\n]{1,300}\]\([^\n)]{1,1200}\))/g,
  )) {
    if (!t) continue;
    let name, content, title;
    if (t.startsWith('\x60') && t.endsWith('\x60') && t.length >= 3) {
      name = 'code';
      content = t.slice(1, -1);
    } else if (t.startsWith('**') && t.endsWith('**') && t.length > 4) {
      name = 'strong';
      content = t.slice(2, -2);
    } else if (/^!?\[/.test(t) && t.includes('](') && t.endsWith(')')) {
      name = 'span';
      content = t.slice(t.indexOf('[') + 1, t.indexOf(']('));
      title = t.slice(t.indexOf('](') + 2, -1);
    } else {
      parent.append(t);
      continue;
    }
    const el = document.createElement(name);
    el.textContent = content;
    if (title) el.title = title;
    parent.append(el);
  }
}

export function paper(source, entry) {
  const article = document.createElement('article');
  article.className = 'kb-paper';
  let code, table, header;
  for (const raw of excerpt(source, entry).split(/\r?\n/).slice(0, 2400)) {
    const t = raw.trim();
    if (t.startsWith('\x60\x60\x60')) {
      if (code) code = null;
      else {
        code = document.createElement('pre');
        article.append(code);
      }
      continue;
    }
    if (code) {
      code.append(raw + '\n');
      continue;
    }
    if (!t || t.startsWith('<a id="')) continue;
    if (t.startsWith('|') && t.endsWith('|')) {
      if (!table) {
        table = document.createElement('table');
        article.append(table);
        header = true;
      }
      if (/^\|[: |\-]+\|$/.test(t)) continue;
      const tr = document.createElement('tr');
      for (const cell of t.slice(1, -1).split('|').slice(0, 20)) {
        const el = document.createElement(header ? 'th' : 'td');
        inline(el, cell.trim());
        tr.append(el);
      }
      table.append(tr);
      header = false;
      continue;
    }
    table = null;
    const h = t.match(/^(#{1,6})\s+(.*)/);
    const p = document.createElement(
      h ? (h[1].length <= 2 ? 'h3' : 'h4') : t.startsWith('>') ? 'blockquote' : 'p',
    );
    inline(p, h ? h[2] : t.replace(/^[-*]\s+/, '• ').replace(/^>\s*/, ''));
    article.append(p);
  }
  return article;
}

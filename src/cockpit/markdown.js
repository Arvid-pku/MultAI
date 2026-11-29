// A small Markdown renderer that builds DOM nodes. Answers come from provider
// pages, so nothing here ever assigns a string to innerHTML: every piece of
// provider text ends up in a text node. Supported: headings, paragraphs,
// ordered and unordered lists (with nesting by indentation), fenced code,
// inline code, emphasis, links (http and https only), tables, block quotes
// and horizontal rules. Anything else is shown as text.

const el = (tag, cls) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  return n;
};

/* ---------- Inline ---------- */

const INLINE = [
  // [regex, handler]; the earliest match in the remaining text wins.
  [/`([^`\n]+)`/, m => { const c = el('code'); c.textContent = m[1]; return c; }],
  [/\[([^\]\n]+)\]\((\S+?)\)/, m => {
    let url = null;
    try { const u = new URL(m[2]); if (u.protocol === 'http:' || u.protocol === 'https:') url = u.href; } catch (_) {}
    if (!url) return document.createTextNode(m[0]);
    const a = el('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    appendInline(a, m[1]);
    return a;
  }],
  [/\*\*([^*\n](?:[^\n]*?[^*\n])?)\*\*/, m => { const s = el('strong'); appendInline(s, m[1]); return s; }],
  [/__([^_\n](?:[^\n]*?[^_\n])?)__/, m => { const s = el('strong'); appendInline(s, m[1]); return s; }],
  [/(?<![\w*])\*([^*\s](?:[^*\n]*?[^*\s])?)\*(?!\w)/, m => { const s = el('em'); appendInline(s, m[1]); return s; }],
  [/(?<![\w_])_([^_\s](?:[^_\n]*?[^_\s])?)_(?!\w)/, m => { const s = el('em'); appendInline(s, m[1]); return s; }],
  [/https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/, m => {
    const a = el('a');
    a.href = m[0];
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = m[0];
    return a;
  }]
];

export function appendInline(parent, text) {
  let rest = String(text);
  while (rest) {
    let best = null;
    for (const [re, make] of INLINE) {
      const m = re.exec(rest);
      if (m && (best === null || m.index < best.m.index)) best = { m, make };
    }
    if (!best) { parent.appendChild(document.createTextNode(rest)); break; }
    if (best.m.index > 0) parent.appendChild(document.createTextNode(rest.slice(0, best.m.index)));
    parent.appendChild(best.make(best.m));
    rest = rest.slice(best.m.index + best.m[0].length);
  }
}

/* ---------- Blocks ---------- */

const RE = {
  fence: /^\s{0,3}(```|~~~)\s*([\w+#.-]*)\s*$/,
  heading: /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/,
  hr: /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
  quote: /^\s{0,3}>\s?(.*)$/,
  item: /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,
  tableSep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
};

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
}

function renderBlocks(lines, parent) {
  let i = 0;
  let para = [];
  const flush = () => {
    if (!para.length) return;
    const p = el('p');
    para.forEach((l, k) => {
      if (k) p.appendChild(el('br'));
      appendInline(p, l.trim());
    });
    parent.appendChild(p);
    para = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { flush(); i++; continue; }

    let m = RE.fence.exec(line);
    if (m) {
      flush();
      const marker = m[1];
      const lang = m[2];
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) body.push(lines[i++]);
      i++; // closing fence (or end of text while the model is still writing)
      const pre = el('pre');
      const code = el('code');
      if (lang) pre.dataset.lang = lang;
      code.textContent = body.join('\n');
      pre.appendChild(code);
      parent.appendChild(pre);
      continue;
    }

    m = RE.heading.exec(line);
    if (m) {
      flush();
      // Answers sit under the round's own heading, so levels start at h3.
      const h = el(`h${Math.min(6, m[1].length + 2)}`);
      appendInline(h, m[2]);
      parent.appendChild(h);
      i++;
      continue;
    }

    if (RE.hr.test(line) && !RE.item.test(line)) { flush(); parent.appendChild(el('hr')); i++; continue; }

    if (RE.quote.test(line)) {
      flush();
      const inner = [];
      while (i < lines.length && RE.quote.test(lines[i])) inner.push(RE.quote.exec(lines[i++])[1]);
      const bq = el('blockquote');
      renderBlocks(inner, bq);
      parent.appendChild(bq);
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flush();
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map(c => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      i += 2;
      const wrap = el('div', 'md-table');
      const table = el('table');
      const thead = el('thead');
      const tr = el('tr');
      head.forEach((c, k) => { const th = el('th'); if (align[k]) th.style.textAlign = align[k]; appendInline(th, c); tr.appendChild(th); });
      thead.appendChild(tr);
      table.appendChild(thead);
      const tbody = el('tbody');
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        const row = el('tr');
        const cells = splitRow(lines[i++]);
        head.forEach((_, k) => { const td = el('td'); if (align[k]) td.style.textAlign = align[k]; appendInline(td, cells[k] || ''); row.appendChild(td); });
        tbody.appendChild(row);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      parent.appendChild(wrap);
      continue;
    }

    m = RE.item.exec(line);
    if (m) {
      flush();
      i = renderList(lines, i, parent);
      continue;
    }

    para.push(line);
    i++;
  }
  flush();
}

// A list starting at lines[start]; returns the index after it. Items indented
// further than the list's own marker become a nested list or continuation text.
function renderList(lines, start, parent) {
  const first = RE.item.exec(lines[start]);
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const list = el(ordered ? 'ol' : 'ul');
  if (ordered) {
    const n = parseInt(first[2], 10);
    if (n !== 1) list.start = n;
  }
  let i = start;
  let li = null;
  let body = [];
  const closeItem = () => {
    if (!li) return;
    if (body.length === 1 && !RE.item.test(body[0])) appendInline(li, body[0].trim());
    else renderBlocks(body.map(l => l.replace(new RegExp(`^\\s{0,${indent + 4}}`), '')), li);
    list.appendChild(li);
    li = null;
    body = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    const m = RE.item.exec(line);
    if (m && m[1].length === indent && /\d/.test(m[2]) === ordered) {
      closeItem();
      li = el('li');
      body = [m[3]];
      i++;
      continue;
    }
    if (m && m[1].length < indent) break;
    if (!line.trim()) {
      // A blank line ends the list unless the next line is indented under it.
      const next = lines[i + 1];
      if (next !== undefined && /^\s+\S/.test(next) && (next.match(/^\s*/)[0].length > indent)) { body.push(''); i++; continue; }
      break;
    }
    if (m && m[1].length > indent) { body.push(line); i++; continue; }
    if (/^\s+\S/.test(line) && line.match(/^\s*/)[0].length > indent) { body.push(line); i++; continue; }
    if (m) break; // a list of the other kind at the same level
    // Lazy continuation of the item's paragraph.
    body.push(line);
    i++;
  }
  closeItem();
  parent.appendChild(list);
  return i;
}

/** Render Markdown text into a DocumentFragment. */
export function renderMarkdown(text) {
  const frag = document.createDocumentFragment();
  renderBlocks(String(text || '').replace(/\r\n?/g, '\n').split('\n'), frag);
  return frag;
}

/** Render plain text (read from a page, no Markdown markers) as paragraphs. */
export function renderPlain(text) {
  const frag = document.createDocumentFragment();
  const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  for (const b of blocks) {
    if (!b.trim()) continue;
    const p = el('p');
    b.split('\n').forEach((l, k) => { if (k) p.appendChild(el('br')); p.appendChild(document.createTextNode(l)); });
    frag.appendChild(p);
  }
  return frag;
}

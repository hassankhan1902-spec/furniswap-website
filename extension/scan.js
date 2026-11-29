// Finds tables and repeated lists on the page that is open, when the user
// clicks "Export data". Injected by popup.js; must be self-contained.
// Reads only this page: it never follows links or loads more results.
// eslint-disable-next-line no-unused-vars
function scanPage() {
  const MAX_ROWS = 2000;
  const MAX_COLS = 30;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'NAV', 'HEADER', 'FOOTER', 'SELECT', 'OPTION', 'BUTTON']);
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = el => {
    if (!el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const blocks = [];

  // ---- Tables
  document.querySelectorAll('table').forEach(t => {
    if (!visible(t) || t.closest('table') !== t && t.parentElement.closest('table')) return; // skip nested
    const trs = [...t.rows].filter(visible);
    if (trs.length < 2) return;
    let header = [...(t.tHead ? t.tHead.rows[0] || {} : trs[0]).cells || []].map(c => clean(c.innerText));
    let bodyRows = t.tHead ? trs.filter(r => r.parentElement !== t.tHead) : trs.slice(1);
    if (!header.some(Boolean)) { header = []; bodyRows = trs; }
    const rows = bodyRows.slice(0, MAX_ROWS).map(r => {
      const cells = [...r.cells].map(c => {
        const a = c.querySelector('a[href]');
        return { text: clean(c.innerText), link: a ? a.href : '' };
      });
      return cells;
    }).filter(r => r.some(c => c.text));
    if (rows.length < 1) return;
    const width = Math.min(MAX_COLS, Math.max(header.length, ...rows.map(r => r.length)));
    const columns = Array.from({ length: width }, (_, i) => header[i] || `Column ${i + 1}`);
    const linkCols = new Set();
    rows.forEach(r => r.forEach((c, i) => { if (c.link && i < width) linkCols.add(i); }));
    const outCols = [];
    columns.forEach((name, i) => { outCols.push(name); if (linkCols.has(i)) outCols.push(`${name} link`); });
    const out = rows.map(r => {
      const o = [];
      for (let i = 0; i < width; i++) {
        const c = r[i] || { text: '', link: '' };
        o.push(c.text);
        if (linkCols.has(i)) o.push(c.link);
      }
      return o;
    });
    const caption = clean(t.caption && t.caption.innerText) || clean(t.getAttribute('aria-label'));
    blocks.push({ kind: 'Table', label: caption, columns: outCols, rows: out, score: out.length * outCols.length * 3 });
  });

  // ---- Repeated items (cards, list rows, articles)
  const sig = el => el.tagName + '.' + [...el.classList].filter(c => !/^(active|selected|odd|even|first|last)$/i.test(c)).sort().join('.');
  const all = document.body.querySelectorAll('*');
  for (const parent of all) {
    if (SKIP.has(parent.tagName) || parent.closest('table')) continue;
    const kids = [...parent.children].filter(k => !SKIP.has(k.tagName));
    if (kids.length < 3) continue;
    const groups = new Map();
    for (const k of kids) { const s = sig(k); groups.set(s, (groups.get(s) || []).concat(k)); }
    for (const [, items] of groups) {
      if (items.length < 3) continue;
      const vis = items.filter(visible);
      if (vis.length < 3) continue;
      const avgText = vis.reduce((n, el) => n + clean(el.innerText).length, 0) / vis.length;
      if (avgText < 8) continue; // icons, spacers
      blocks.push({ kind: 'List', parent, items: vis.slice(0, MAX_ROWS), avgText });
    }
  }

  // Drop lists nested inside another list's items (keep the outer one).
  const lists = blocks.filter(b => b.kind === 'List');
  const keep = lists.filter(b => !lists.some(o => o !== b && o.items.some(it => it !== b.parent && it.contains(b.parent))));

  // Column name for a piece of text: a label on the element or a parent inside
  // the item (aria-label, itemprop, data-testid), else a readable class name,
  // else a heading/time hint, else "Text".
  const nameOf = el => clean(el.getAttribute('aria-label') || el.getAttribute('itemprop') || el.getAttribute('data-testid') || '');
  const fieldKey = (el, item, used) => {
    let k = '';
    for (let p = el; p && !k; p = p === item ? null : p.parentElement) k = nameOf(p);
    if (!k) k = [...el.classList].find(c => /^[a-z][a-z_-]{2,24}$/i.test(c)) || '';
    if (!k) k = /^H[1-6]$/.test(el.tagName) ? 'Heading' : el.tagName === 'TIME' ? 'Time' : 'Text';
    k = k.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase()).slice(0, 40);
    let name = k, n = 2;
    while (used.has(name)) name = `${k} ${n++}`;
    used.add(name);
    return name;
  };

  const listBlocks = keep.map(b => {
    const recs = b.items.map(item => {
      const rec = {};
      const used = new Set();
      // Leaf-ish elements with their own text, in document order.
      const walker = document.createTreeWalker(item, NodeFilter.SHOW_ELEMENT);
      let el = item;
      const seenText = new Set();
      while (el) {
        if (!SKIP.has(el.tagName) && !el.closest('button,[role="button"]')) {
          const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ');
          const text = clean(own) || (el.children.length === 0 ? clean(el.innerText) : '');
          // Skip separators like "•" or "|".
          if (text && /[\p{L}\p{N}]/u.test(text) && !seenText.has(text) && visible(el)) {
            seenText.add(text);
            rec[fieldKey(el, item, used)] = text;
          }
        }
        el = walker.nextNode();
      }
      const a = item.matches('a[href]') ? item : item.querySelector('a[href]');
      if (a) rec.Link = a.href;
      const img = item.querySelector('img[src]');
      if (img && !/^data:/.test(img.currentSrc || img.src)) rec.Image = img.currentSrc || img.src;
      return rec;
    });
    // Columns present in at least 30% of the items, in first-seen order.
    const counts = new Map();
    recs.forEach(r => Object.keys(r).forEach(k => counts.set(k, (counts.get(k) || 0) + 1)));
    const cols = [...counts.keys()].filter(k => counts.get(k) >= Math.max(2, recs.length * 0.3)).slice(0, MAX_COLS);
    if (cols.length < 1) return null;
    const rows = recs.map(r => cols.map(c => r[c] || ''));
    const sec = b.parent.closest('section,[aria-label]');
    const head = clean(sec ? sec.getAttribute('aria-label') || '' : '');
    return { kind: 'List', label: head, columns: cols, rows, score: rows.length * cols.length * Math.min(b.avgText, 80) / 10 };
  }).filter(Boolean);

  // Drop duplicate rows within each block, then rank blocks.
  const result = blocks.filter(b => b.kind === 'Table').concat(listBlocks).map(b => {
    const seen = new Set();
    const rows = b.rows.filter(r => { const k = r.join('\u0001'); if (seen.has(k)) return false; seen.add(k); return true; });
    return { kind: b.kind, label: b.label || '', columns: b.columns, rows, score: b.score };
  }).filter(b => b.rows.length >= 2 || b.kind === 'Table')
    .sort((x, y) => y.score - x.score)
    .slice(0, 8)
    .map(({ score, ...b }) => b);

  return { title: document.title, url: location.href, blocks: result };
}

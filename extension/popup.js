// FurniSwap tools popup.
//  - "Pick for quote": tick OLX listings and send them to a FurniSwap quote.
//  - "Export data": save the tables or lists on the page you're viewing as
//    CSV/JSON. Reads only the open page, only when you click; it never opens
//    pages or loads more results.
const MAX_PICKS = 20;
const $ = id => document.getElementById(id);

let activeTab = null;
let isOlx = false;

// ------------------------------------------------------------ tabs
function show(view) {
  const pick = view === 'pick';
  $('tabPick').setAttribute('aria-selected', String(pick));
  $('tabExport').setAttribute('aria-selected', String(!pick));
  $('viewPick').hidden = !pick;
  $('viewExport').hidden = pick;
  if (!pick) startExport();
}
$('tabPick').addEventListener('click', () => show('pick'));
$('tabExport').addEventListener('click', () => show('export'));

// ------------------------------------------------------------ OLX picker
// Runs inside the OLX tab, so it must be self-contained.
function readListings() {
  const text = (card, label) => {
    const el = card.querySelector(`[aria-label="${label}"]`);
    return el ? el.innerText.replace(/\s+/g, ' ').trim() : '';
  };
  const toRupees = s => {
    const m = s.match(/Rs\.?\s*([\d,]+(?:\.\d+)?)\s*(Lacs?|Lakhs?|Crores?)?/i);
    if (!m) return null;
    const unit = (m[2] || '').toLowerCase();
    const factor = unit.startsWith('l') ? 100000 : unit.startsWith('c') ? 10000000 : 1;
    return Math.round(Number(m[1].replace(/,/g, '')) * factor);
  };
  const seen = new Set();
  const out = [];
  for (const card of document.querySelectorAll('article')) {
    const link = card.querySelector('a[href*="/item/"]');
    if (!link) continue;
    const url = new URL(link.href);
    const href = url.origin + url.pathname;
    const priceRs = toRupees(text(card, 'Price'));
    const title = text(card, 'Title') || link.getAttribute('title') || '';
    if (!priceRs || !title || seen.has(href)) continue;
    seen.add(href);
    out.push({
      url: href,
      title,
      priceRs,
      city: text(card, 'Location').replace(/\s*•.*$/, ''),
      featured: Boolean(card.querySelector('[aria-label="Featured"]')),
    });
  }
  return out;
}

function el(tag, className, textContent) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (textContent != null) n.textContent = textContent;
  return n;
}

function pickRow(l, i) {
  const li = el('li');
  const label = el('label');
  const box = el('input');
  box.type = 'checkbox';
  box.value = String(i);
  const body = el('div');
  const price = el('div', 'price', 'Rs ' + l.priceRs.toLocaleString('en-PK') + ' ');
  if (l.featured) price.append(el('span', 'tag', 'Featured ad'));
  body.append(price, el('div', '', l.title), el('div', 'hint', l.city));
  label.append(box, body);
  li.append(label);
  return li;
}

async function startPick() {
  if (!isOlx) {
    $('msg').textContent = 'Open an OLX search first: in a FurniSwap quote, click "search OLX". To save data from this page, use "Export data".';
    return;
  }
  const { olxTarget: target } = await chrome.storage.local.get('olxTarget');
  if (!target) {
    $('msg').textContent = 'No quote selected. In the FurniSwap admin, open a quote and click "search OLX".';
    return;
  }
  $('target').textContent = `For quote ${target.id}${target.name ? ' · ' + target.name : ''}`;

  let listings = [];
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: activeTab.id }, func: readListings });
    listings = (res && res.result) || [];
  } catch (err) {
    $('msg').textContent = 'Could not read this page: ' + err.message;
    return;
  }
  if (!listings.length) {
    $('msg').textContent = 'No listings with prices found on this page. Wait for it to load, or open a search results page.';
    return;
  }
  $('msg').textContent = 'Tick only the listings that match the customer\'s item (3 or more set the price: 85% of their median).';
  listings.forEach((l, i) => $('list').append(pickRow(l, i)));

  const picked = () => [...$('list').querySelectorAll('input:checked')].map(b => listings[Number(b.value)]);
  $('list').addEventListener('change', () => {
    const n = picked().length;
    $('send').disabled = !n || n > MAX_PICKS;
    $('send').textContent = n > MAX_PICKS ? `Pick at most ${MAX_PICKS}` : n ? `Send ${n} to quote` : 'Send to quote';
  });
  $('send').addEventListener('click', async () => {
    await chrome.storage.local.set({ olxPicks: { folderId: target.folderId, listings: picked(), at: Date.now() } });
    $('send').disabled = true;
    $('msg').textContent = 'Sent. Go to the FurniSwap admin tab and press "Apply to quote".';
  });
}

// ------------------------------------------------------------ export
let exportStarted = false;
let scan = null;

async function startExport() {
  if (exportStarted) return;
  exportStarted = true;
  if (!/^https?:/.test(activeTab.url || '')) {
    $('exMsg').textContent = 'This page can\'t be read (browser or extension page). Open a website first.';
    return;
  }
  try {
    const target = { tabId: activeTab.id };
    await chrome.scripting.executeScript({ target, files: ['scan.js'] });
    const [res] = await chrome.scripting.executeScript({ target, func: () => scanPage() }); // eslint-disable-line no-undef
    scan = res && res.result;
    if (isOlx) {
      const [olx] = await chrome.scripting.executeScript({ target, func: readListings });
      const rows = (olx && olx.result) || [];
      showLibrarySave(rows);
      if (rows.length) {
        scan.blocks.unshift({
          kind: 'OLX listings',
          label: '',
          columns: ['Title', 'Price (Rs)', 'City', 'Featured ad', 'Link'],
          rows: rows.map(l => [l.title, l.priceRs, l.city, l.featured ? 'yes' : 'no', l.url]),
        });
      }
    }
  } catch (err) {
    $('exMsg').textContent = 'Could not read this page: ' + err.message;
    return;
  }
  if (!scan || !scan.blocks.length) {
    $('exMsg').textContent = 'No tables or lists found on this page. Wait for it to load and try again.';
    return;
  }
  $('exMsg').textContent = `Found ${scan.blocks.length} data block${scan.blocks.length > 1 ? 's' : ''}. Pick one:`;
  const sel = $('exBlock');
  scan.blocks.forEach((b, i) => {
    const o = el('option', '', `${b.kind}${b.label ? ' "' + b.label.slice(0, 30) + '"' : ''} · ${b.rows.length} rows × ${b.columns.length} columns (${b.columns.slice(0, 3).join(', ')}${b.columns.length > 3 ? '…' : ''})`);
    o.value = String(i);
    sel.append(o);
  });
  sel.hidden = false;
  sel.addEventListener('change', preview);
  $('exActions').hidden = false;
  preview();
}

function current() { return scan.blocks[Number($('exBlock').value) || 0]; }

function preview() {
  const b = current();
  const table = el('table');
  const head = el('tr');
  b.columns.forEach(c => head.append(el('th', '', c)));
  table.append(head);
  b.rows.slice(0, 5).forEach(r => {
    const tr = el('tr');
    r.forEach(v => { const td = el('td', '', String(v)); td.title = String(v); tr.append(td); });
    table.append(tr);
  });
  $('exPreview').replaceChildren(table);
  $('exPreview').hidden = false;
}

// Cells that start with = + - @ would run as formulas in Excel; keep them as text.
function safeCell(v) {
  const s = String(v == null ? '' : v);
  return /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" + s : s;
}
function toCsv(b) {
  const q = v => { const s = safeCell(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return [b.columns, ...b.rows].map(r => r.map(q).join(',')).join('\r\n');
}
function toTsv(b) {
  const q = v => safeCell(v).replace(/[\t\r\n]+/g, ' ');
  return [b.columns, ...b.rows].map(r => r.map(q).join('\t')).join('\n');
}
function fileName(ext) {
  let host = 'page';
  try { host = new URL(scan.url).hostname.replace(/^www\./, ''); } catch { /* keep default */ }
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  return `${host}_${stamp}.${ext}`;
}
function download(text, type, ext) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a');
  a.href = url;
  a.download = fileName(ext);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function flash(button, text) {
  const old = button.textContent;
  button.textContent = text;
  setTimeout(() => { button.textContent = old; }, 1500);
}

$('exCsv').addEventListener('click', () => {
  download('﻿' + toCsv(current()), 'text/csv;charset=utf-8', 'csv'); // BOM so Excel reads Urdu correctly
  flash($('exCsv'), 'Saved to Downloads');
});
$('exJson').addEventListener('click', () => {
  const b = current();
  const objs = b.rows.map(r => Object.fromEntries(b.columns.map((c, i) => [c, r[i]])));
  download(JSON.stringify({ source: scan.url, title: scan.title, savedAt: new Date().toISOString(), rows: objs }, null, 2), 'application/json', 'json');
  flash($('exJson'), 'Saved');
});
$('exCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(toTsv(current()));
    flash($('exCopy'), 'Copied');
  } catch (err) {
    flash($('exCopy'), 'Copy failed');
  }
});

// ------------------------------------------------------------ price library
// Hands the listings on this OLX page to the FurniSwap admin tab, which saves
// them (it has the team member's login). Nothing is sent anywhere else.
function showLibrarySave(rows) {
  $('libBox').hidden = false;
  if (!rows.length) {
    $('libMsg').textContent = 'No listings with prices on this page yet. Wait for it to load or scroll down, then open this again.';
    $('libSave').disabled = true;
    return;
  }
  const plain = rows.filter(r => !r.featured).length;
  $('libMsg').textContent = `${rows.length} listings on this page (${rows.length - plain} featured ads, usually shops, are saved but not counted). Scroll down first to load more.`;
  $('libSave').addEventListener('click', async () => {
    $('libSave').disabled = true;
    await chrome.storage.local.set({
      libraryPending: { listings: rows, search: activeTab.url, at: Date.now() },
    });
    $('libSave').textContent = 'Sent';
    $('libMsg').textContent = 'Sent. The furniswap.pk/admin tab saves it within a few seconds (open it if it isn\'t open). You can go to the next search.';
  });
}

// ------------------------------------------------------------ start
(async function () {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = '';
  try { host = new URL(activeTab.url).hostname; } catch { /* no URL */ }
  isOlx = /^(www\.)?olx\.com\.pk$/.test(host);
  const { olxTarget } = await chrome.storage.local.get('olxTarget');
  // Open on the picker only when it can be used; otherwise go straight to export.
  if (isOlx && olxTarget) { show('pick'); startPick(); } else { startPick(); show('export'); }
})();

// Reads the OLX listings already on screen, only when you open this popup.
// It never opens pages, pages through results or runs in the background.
const MAX_PICKS = 20;
const $ = id => document.getElementById(id);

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

function row(l, i) {
  const el = (tag, className, textContent) => {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (textContent != null) n.textContent = textContent;
    return n;
  };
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

(async function () {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = '';
  try { host = new URL(tab.url).hostname; } catch { /* no URL */ }
  if (!/^(www\.)?olx\.com\.pk$/.test(host)) {
    $('msg').textContent = 'Open an OLX search first: in a FurniSwap quote, click "search OLX".';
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
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readListings });
    listings = (res && res.result) || [];
  } catch (err) {
    $('msg').textContent = 'Could not read this page: ' + err.message;
    return;
  }
  if (!listings.length) {
    $('msg').textContent = 'No listings with prices found on this page. Wait for it to load, or open a search results page.';
    return;
  }
  $('msg').textContent = 'Tick only the listings that match the customer\'s item (3 or more are needed to cap the price).';
  listings.forEach((l, i) => $('list').append(row(l, i)));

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
})();

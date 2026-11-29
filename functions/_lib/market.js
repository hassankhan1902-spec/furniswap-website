// OLX listings: validation shared by the hand-picked comparables (Chrome
// extension → admin "comparables" action) and, later, the price library.
// We never fetch olx.com.pk from the server: OLX blocks automated access.

const MAX_LISTINGS = 8;
const MIN_PRICE = 1000;
const MAX_PRICE = 2000000;
const SIMILARITY = ['high', 'medium', 'low'];

// Keeps only real-looking OLX listings: https links on olx.com.pk, a sane
// price, no duplicates. `trusted` false marks every listing "low" so it can't
// move the price.
export function cleanListings(raw, trusted, max = MAX_LISTINGS) {
  const seen = new Set();
  const out = [];
  for (const l of raw || []) {
    if (!l || typeof l !== 'object') continue;
    let url;
    try { url = new URL(String(l.url || '')); } catch { continue; }
    if (url.protocol !== 'https:' || !/^(www\.)?olx\.com\.pk$/i.test(url.hostname)) continue;
    url.hash = '';
    const key = url.href.replace(/\/$/, '');
    if (seen.has(key)) continue;
    const priceRs = Math.round(Number(String(l.priceRs).replace(/[^\d.]/g, '')));
    if (!(priceRs >= MIN_PRICE && priceRs <= MAX_PRICE)) continue;
    seen.add(key);
    let similarity = SIMILARITY.includes(String(l.similarity).toLowerCase()) ? String(l.similarity).toLowerCase() : 'low';
    if (!trusted) similarity = 'low';
    out.push({
      source: 'olx',
      listingType: 'used',
      title: String(l.title || '').slice(0, 140),
      priceRs,
      url: url.href,
      city: String(l.city || '').slice(0, 40),
      similarity,
    });
    if (out.length >= max) break;
  }
  return out;
}

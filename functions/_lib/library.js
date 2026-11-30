// FurniSwap price library: OLX listings the team saves by hand (Chrome
// extension → admin page → POST /api/admin/library), stored in Cloudflare D1
// (binding PRICES_DB, database "furniswap_prices"), sorted by a Workers AI
// model into furniture types, and used by quotes as the market price.
//
// We never fetch OLX from the server. Everything here comes from pages a team
// member opened and chose to save.
//
// Table (created once through the Cloudflare API):
//   listings(url PK, title, price_rs, city, featured, search, first_seen,
//            last_seen, saved_by, type_key, kind, confidence, classified_at)

import { BENCHMARKS } from './valuation.js';
import { cleanListings } from './market.js';
import { currentModel, parseModelJson } from './pricing.js';

export const LIBRARY_WINDOW_DAYS = 60;   // listings older than this don't count
export const LIBRARY_MIN_LISTINGS = 5;   // fewer and the type has no market price
export const STALE_DAYS = 30;            // shown in red on the library page
const MAX_SAVE = 60;
const CLASSIFY_BATCH = 20;
const TWIN_CITIES = /islamabad|rawalpindi/i;

// The weekly checklist: one OLX search per furniture type.
export const LIBRARY_SEARCHES = [
  ['sofa-3', '3 seater sofa'],
  ['sofa-5', '5 seater sofa set'],
  ['sofa-7', '7 seater sofa set'],
  ['sofa-l', 'L shape sofa'],
  ['sofa-1', 'sofa chair'],
  ['bed-king', 'king size bed'],
  ['bed-queen', 'queen size bed'],
  ['bed-single', 'single bed'],
  ['dining-4', '4 seater dining table'],
  ['dining-6', '6 seater dining table'],
  ['dining-8', '8 seater dining table'],
  ['storage-2', '2 door wardrobe'],
  ['storage-3', '3 door wardrobe'],
  ['dresser', 'dressing table'],
  ['table-center', 'center table'],
  ['credenza', 'tv console'],
].map(([typeKey, query]) => ({
  typeKey,
  query,
  url: `https://www.olx.com.pk/items/q-${encodeURIComponent(query.replace(/\s+/g, '-'))}`,
}));

export function libraryEnabled(env) {
  return Boolean(env && env.PRICES_DB);
}

const now = () => new Date().toISOString();
const daysAgo = d => new Date(Date.now() - d * 86400000).toISOString();

// Saves listings from one OLX page. Returns { received, saved, added }.
export async function saveListings(env, raw, { search = '', by = '' } = {}) {
  // Same checks as hand-picked comparables: olx.com.pk https links, sane prices.
  const featuredByUrl = new Map((raw || []).map(l => [String(l && l.url || '').replace(/\/$/, ''), Boolean(l && l.featured)]));
  const clean = cleanListings((raw || []).map(l => ({ ...l, similarity: 'high' })), true, MAX_SAVE);
  if (!clean.length) return { received: (raw || []).length, saved: 0, added: 0 };
  const db = env.PRICES_DB;
  const at = now();
  const before = await db.prepare(`SELECT COUNT(*) AS n FROM listings`).first('n');
  await db.batch(clean.map(l => db.prepare(
    `INSERT INTO listings (url, title, price_rs, city, featured, search, first_seen, last_seen, saved_by)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8)
     ON CONFLICT(url) DO UPDATE SET
       price_rs = excluded.price_rs, city = excluded.city, featured = excluded.featured,
       last_seen = excluded.last_seen, saved_by = excluded.saved_by,
       classified_at = CASE WHEN listings.title = excluded.title THEN listings.classified_at ELSE NULL END,
       title = excluded.title`,
  ).bind(l.url, l.title, l.priceRs, l.city, featuredByUrl.get(l.url.replace(/\/$/, '')) ? 1 : 0, String(search).slice(0, 200), at, String(by).slice(0, 120))));
  const after = await db.prepare(`SELECT COUNT(*) AS n FROM listings`).first('n');
  return { received: raw.length, saved: clean.length, added: after - before };
}

const KINDS = ['used', 'new', 'shop', 'wanted', 'unclear'];
const TYPE_KEYS = Object.keys(BENCHMARKS);

const CLASSIFY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['results'],
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['i', 'typeKey', 'kind', 'confidence'],
        properties: {
          i: { type: 'integer' },
          typeKey: { type: 'string', enum: [...TYPE_KEYS, 'none'] },
          kind: { type: 'string', enum: KINDS },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
      },
    },
  },
};

const CLASSIFY_PROMPT = `You sort OLX Pakistan furniture listings for a used-furniture trade-in business. For each numbered listing (title and asking price in rupees), give:
- typeKey: the best match from ${TYPE_KEYS.map(k => `${k} (${BENCHMARKS[k].name})`).join(', ')}; or "none" if it isn't one of these pieces of furniture (e.g. a whole house of items, a mattress only, a part, a service).
- kind: "used" for a private seller selling their own used item; "new" for a new item; "shop" for a shop, factory, maker or custom-order ad (words like "customized", "order now", "all sizes", "factory price", "free delivery", several sizes or colours offered); "wanted" if they want to buy; "unclear" otherwise.
- confidence: high, medium or low.
Sets count by total seats (3+2 is sofa-5; 3+2+1+1 is sofa-7). Reply with JSON only: {"results":[{"i":1,"typeKey":"...","kind":"...","confidence":"..."}]}, one entry per listing.`;

// Sorts up to `limit` unclassified listings with Workers AI. Returns { done, neurons }.
export async function classifyPending(env, limit = 60) {
  if (!env.AI) return { done: 0, neurons: 0 };
  const db = env.PRICES_DB;
  const { results: rows } = await db.prepare(
    `SELECT url, title, price_rs FROM listings WHERE classified_at IS NULL ORDER BY last_seen DESC LIMIT ?1`,
  ).bind(limit).all();
  let done = 0;
  let neurons = 0;
  const [model, variant] = currentModel(env).split('#');
  for (let start = 0; start < rows.length; start += CLASSIFY_BATCH) {
    const batch = rows.slice(start, start + CLASSIFY_BATCH);
    const text = batch.map((r, k) => `${k + 1}. ${r.title} | Rs ${r.price_rs}`).join('\n');
    const inputs = {
      messages: [
        { role: 'system', content: CLASSIFY_PROMPT },
        { role: 'user', content: text },
      ],
      response_format: { type: 'json_schema', json_schema: { name: 'listings', schema: CLASSIFY_SCHEMA, strict: true } },
      max_tokens: 3000,
      temperature: 0.1,
    };
    if (variant === 'nothink') inputs.chat_template_kwargs = { enable_thinking: false };
    let parsed;
    try {
      const result = await env.AI.run(model, inputs);
      neurons += Number(result && result.usage && result.usage.neurons) || 0;
      parsed = parseModelJson(result);
    } catch (err) {
      console.error('library classify failed:', err && err.message);
      break; // try again on the next save
    }
    const at = now();
    const updates = [];
    for (const r of (parsed && parsed.results) || []) {
      const row = batch[Number(r.i) - 1];
      if (!row) continue;
      const typeKey = TYPE_KEYS.includes(r.typeKey) ? r.typeKey : null;
      const kind = KINDS.includes(r.kind) ? r.kind : 'unclear';
      const confidence = ['high', 'medium', 'low'].includes(r.confidence) ? r.confidence : 'low';
      updates.push(db.prepare(`UPDATE listings SET type_key = ?2, kind = ?3, confidence = ?4, classified_at = ?5 WHERE url = ?1`)
        .bind(row.url, typeKey, kind, confidence, at));
    }
    if (updates.length) await db.batch(updates);
    done += updates.length;
  }
  return { done, neurons: Math.round(neurons * 10) / 10 };
}

// Listings that count as the used-market price for a type: private used
// sellers, not featured (paid ads are mostly shops), seen in the last 60 days.
const USABLE = `type_key = ?1 AND kind = 'used' AND featured = 0 AND confidence != 'low' AND last_seen >= ?2`;

function median(values) {
  const v = values.filter(n => n > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

// Market price for one type: Islamabad/Rawalpindi listings when there are
// enough, otherwise all of Pakistan. Returns null when there isn't enough data.
// { comparables (for priceFromMarket), median, count, scope }
export async function libraryMarket(env, typeKey) {
  if (!libraryEnabled(env) || !typeKey || typeKey === 'other') return null;
  const { results } = await env.PRICES_DB.prepare(
    `SELECT url, title, price_rs, city, confidence FROM listings WHERE ${USABLE} ORDER BY last_seen DESC LIMIT 200`,
  ).bind(typeKey, daysAgo(LIBRARY_WINDOW_DAYS)).all();
  const local = results.filter(r => TWIN_CITIES.test(r.city || ''));
  const use = local.length >= LIBRARY_MIN_LISTINGS ? local : results;
  if (use.length < LIBRARY_MIN_LISTINGS) return null;
  return {
    comparables: use.map(r => ({
      source: 'olx', listingType: 'used', title: r.title, priceRs: r.price_rs, url: r.url, city: r.city,
      similarity: r.confidence === 'high' ? 'high' : 'medium',
    })),
    median: median(use.map(r => r.price_rs)),
    count: use.length,
    scope: use === local ? 'Islamabad & Rawalpindi' : 'all Pakistan',
  };
}

// Per-type overview for the library page.
export async function libraryStats(env) {
  const db = env.PRICES_DB;
  const since = daysAgo(LIBRARY_WINDOW_DAYS);
  const [{ results: usable }, totals, pending] = await Promise.all([
    db.prepare(`SELECT type_key, price_rs, city, last_seen FROM listings
                WHERE kind = 'used' AND featured = 0 AND confidence != 'low' AND last_seen >= ?1 AND type_key IS NOT NULL`).bind(since).all(),
    db.prepare(`SELECT COUNT(*) AS all_rows, SUM(CASE WHEN kind = 'used' AND featured = 0 THEN 1 ELSE 0 END) AS used_rows,
                MAX(last_seen) AS last_saved FROM listings`).first(),
    db.prepare(`SELECT COUNT(*) AS n FROM listings WHERE classified_at IS NULL`).first('n'),
  ]);
  const byType = {};
  for (const r of usable) (byType[r.type_key] = byType[r.type_key] || []).push(r);
  const staleBefore = daysAgo(STALE_DAYS);
  const types = Object.keys(BENCHMARKS).filter(k => k !== 'other').map(k => {
    const rows = byType[k] || [];
    const local = rows.filter(r => TWIN_CITIES.test(r.city || ''));
    const use = local.length >= LIBRARY_MIN_LISTINGS ? local : rows;
    const last = rows.reduce((m, r) => (r.last_seen > m ? r.last_seen : m), '');
    return {
      typeKey: k,
      name: BENCHMARKS[k].name,
      catalogue: BENCHMARKS[k].base,
      count: use.length,
      localCount: local.length,
      median: use.length >= LIBRARY_MIN_LISTINGS ? median(use.map(r => r.price_rs)) : null,
      lastSeen: last || null,
      stale: !last || last < staleBefore,
    };
  });
  return {
    types,
    totals: { listings: totals.all_rows || 0, used: totals.used_rows || 0, lastSaved: totals.last_saved || null, pending: pending || 0 },
    windowDays: LIBRARY_WINDOW_DAYS,
    minListings: LIBRARY_MIN_LISTINGS,
  };
}

// GET  /api/admin/library   per-type market prices, totals and the weekly OLX checklist
// POST /api/admin/library   { listings: [{ url, title, priceRs, city, featured }], search }
//                           saves one OLX page's listings (sent by the FurniSwap extension
//                           through the admin page) and sorts new ones with Workers AI.
import { adminJson } from './_middleware.js';
import { LIBRARY_SEARCHES, classifyPending, libraryEnabled, libraryStats, saveListings } from '../../_lib/library.js';

export async function onRequestGet({ env }) {
  if (!libraryEnabled(env)) return adminJson(503, { ok: false, error: 'The price library database (PRICES_DB) is not connected.' });
  return adminJson(200, { ok: true, searches: LIBRARY_SEARCHES, ...(await libraryStats(env)) });
}

export async function onRequestPost({ env, request, data }) {
  if (!libraryEnabled(env)) return adminJson(503, { ok: false, error: 'The price library database (PRICES_DB) is not connected.' });
  let body;
  try { body = await request.json(); } catch { return adminJson(400, { ok: false, error: 'Invalid request.' }); }
  const listings = Array.isArray(body && body.listings) ? body.listings.slice(0, 100) : [];
  let search = '';
  try {
    const u = new URL(String(body.search || ''));
    if (/^(www\.)?olx\.com\.pk$/i.test(u.hostname)) search = u.origin + u.pathname;
  } catch { /* not a URL */ }
  const saved = await saveListings(env, listings, { search, by: data.adminEmail });
  const sorted = await classifyPending(env, 60);
  console.log(JSON.stringify({ library: 'save', by: data.adminEmail, search, ...saved, classified: sorted.done, neurons: sorted.neurons }));
  return adminJson(200, { ok: true, ...saved, classified: sorted.done, neurons: sorted.neurons });
}

// Manufacturer rates (what FurniSwap pays), kept in Cloudflare D1 (binding
// PRICES_DB). Rates live only in the database, never in the project files.
//
// GET  /api/admin/rates                      all entries (newest first), profit % and set selling prices
// POST /api/admin/rates { action: 'seats', code, value }  seat count for a sofa ('' = back to the usual)
// POST /api/admin/rates { action: 'sell', code, component, value }  own selling price ('' = back to profit %)
// POST /api/admin/rates { action: 'add', rate }       a new entry; older ones stay as history
// POST /api/admin/rates { action: 'delete', id }      removes one entry (typing mistakes)
// POST /api/admin/rates { action: 'margin', value, maker?, category? }  profit % on cost: overall, for one maker, one category, or one maker in one category ('' = back to the next one up)
//
// Tables (created once through the Cloudflare API):
//   rates(id INTEGER PK, manufacturer, code, category, product, size, component,
//         unit_price, qty, confirmed, note, quoted_on, created_by)
//   rate_settings(key TEXT PK, value TEXT)
import { adminJson } from './_middleware.js';

const NOT_CONNECTED = { ok: false, error: 'The rates database (PRICES_DB) is not connected.' };

const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

export async function onRequestGet({ env }) {
  if (!env.PRICES_DB) return adminJson(503, NOT_CONNECTED);
  const [{ results }, { results: settings }] = await Promise.all([
    env.PRICES_DB.prepare(`SELECT * FROM rates ORDER BY quoted_on DESC, id DESC`).all(),
    env.PRICES_DB.prepare(`SELECT key, value FROM rate_settings`).all(),
  ]);
  let margin = 0;
  const margins = {}; // per maker
  const categoryMargins = {}; // per category, all makers
  const makerCategory = {}; // "maker|category"
  const selling = {}; // "code|part" → rupees
  const seats = {}; // code → seats
  for (const s of settings) {
    if (s.key === 'margin') margin = Number(s.value) || 0;
    else if (s.key.startsWith('seats:')) seats[s.key.slice(6)] = Number(s.value) || 0;
    else if (s.key.startsWith('marginc:')) categoryMargins[s.key.slice(8)] = Number(s.value) || 0;
    else if (s.key.startsWith('margin:')) {
      const name = s.key.slice(7);
      (name.includes('|') ? makerCategory : margins)[name] = Number(s.value) || 0;
    }
    else if (s.key.startsWith('sell:')) selling[s.key.slice(5)] = Number(s.value);
  }
  return adminJson(200, { ok: true, rates: results, margin, margins, categoryMargins, makerCategory, seats, selling });
}

export async function onRequestPost({ env, request, data }) {
  if (!env.PRICES_DB) return adminJson(503, NOT_CONNECTED);
  let body;
  try { body = await request.json(); } catch { return adminJson(400, { ok: false, error: 'Invalid request.' }); }
  const db = env.PRICES_DB;
  const bad = error => adminJson(400, { ok: false, error });

  if (body.action === 'margin') {
    const maker = text(body.maker, 80).replace(/\|/g, '');
    const category = text(body.category, 40).replace(/\|/g, '');
    const key = maker && category ? `margin:${maker}|${category}` : maker ? `margin:${maker}` : category ? `marginc:${category}` : 'margin';
    if ((maker || category) && body.value === '') { // back to the next setting up
      await db.prepare(`DELETE FROM rate_settings WHERE key = ?1`).bind(key).run();
      return adminJson(200, { ok: true });
    }
    const value = Number(body.value);
    if (body.value === '' || !(value >= 0 && value <= 500)) return bad('The margin must be between 0 and 500%.');
    await db.prepare(
      `INSERT INTO rate_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).bind(key, String(value)).run();
    return adminJson(200, { ok: true });
  }

  // Seat count for one sofa design (whichever manufacturer makes it).
  if (body.action === 'seats') {
    const code = text(body.code, 20).toLowerCase();
    if (!code) return bad('Design code is needed.');
    const key = `seats:${code}`;
    if (body.value === '') {
      await db.prepare(`DELETE FROM rate_settings WHERE key = ?1`).bind(key).run();
      return adminJson(200, { ok: true });
    }
    const value = Number(body.value);
    if (!(Number.isInteger(value) && value >= 1 && value <= 20)) return bad('Seats must be a whole number from 1 to 20.');
    await db.prepare(
      `INSERT INTO rate_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).bind(key, String(value)).run();
    return adminJson(200, { ok: true });
  }

  // One selling price per design part, whichever manufacturer makes it.
  if (body.action === 'sell') {
    const code = text(body.code, 20).toLowerCase();
    const component = text(body.component, 60).toLowerCase();
    if (!code || !component) return bad('Design code and part are needed.');
    const key = `sell:${code}|${component}`;
    if (body.value === '') {
      await db.prepare(`DELETE FROM rate_settings WHERE key = ?1`).bind(key).run();
      return adminJson(200, { ok: true });
    }
    const value = Math.round(Number(body.value));
    if (!(value > 0 && value <= 100000000)) return bad('Enter the selling price in rupees.');
    await db.prepare(
      `INSERT INTO rate_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).bind(key, String(value)).run();
    return adminJson(200, { ok: true });
  }

  if (body.action === 'delete') {
    await db.prepare(`DELETE FROM rates WHERE id = ?1`).bind(Number(body.id) || 0).run();
    return adminJson(200, { ok: true });
  }

  if (body.action === 'add') {
    const r = body.rate || {};
    const row = {
      manufacturer: text(r.manufacturer, 80),
      code: text(r.code, 20).toLowerCase(),
      category: text(r.category, 40),
      product: text(r.product, 120),
      size: text(r.size, 120),
      component: text(r.component, 60),
      unitPrice: Math.round(Number(r.unitPrice)),
      qty: Number(r.qty),
      note: text(r.note, 300),
      quotedOn: text(r.quotedOn, 10),
    };
    if (!row.manufacturer || !row.code || !row.product || !row.component) return bad('Manufacturer, code, product and part are needed.');
    if (!(row.unitPrice > 0 && row.unitPrice <= 100000000)) return bad('Enter the rate in rupees.');
    if (!(Number.isInteger(row.qty) && row.qty >= 0 && row.qty <= 100)) return bad('Quantity must be a whole number from 0 to 100.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.quotedOn)) return bad('Enter the date the rate was given.');
    await db.prepare(
      `INSERT INTO rates (manufacturer, code, category, product, size, component, unit_price, qty, confirmed, note, quoted_on, created_by)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
    ).bind(row.manufacturer, row.code, row.category, row.product, row.size, row.component, row.unitPrice, row.qty,
      r.confirmed ? 1 : 0, row.note, row.quotedOn, data.adminEmail).run();
    return adminJson(200, { ok: true });
  }

  return bad('Unknown action.');
}

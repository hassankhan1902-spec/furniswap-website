// Customer list (CRM). Data in D1 (PRICES_DB), see functions/_lib/crm.js.
//
// GET  /api/admin/crm/customers?stage=lead|...|all&due=1&q=text
//      customers (up to 500), counts per stage and how many follow-ups are due
// POST /api/admin/crm/customers { action: 'create', customer: { name, phone, business, area, source, stage, followUp, note } }
// POST /api/admin/crm/customers { action: 'import', perDay, leads: [...] }   outreach leads, see importLeads
import { adminJson } from '../_middleware.js';
import { normalizePhone } from '../../../_lib/intake.js';
import { STAGES, STAGE_KEYS, SOURCES, ensureCrmTables } from '../../../_lib/crm.js';

const NOT_CONNECTED = { ok: false, error: 'The database (PRICES_DB) is not connected.' };

// Today's date in Pakistan (UTC+5), as YYYY-MM-DD.
export const todayPk = () => new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);

export const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// Checks customer fields from the admin page. Returns { fields } or { error }.
// Only the keys present in `c` are returned (for partial updates).
export function cleanCustomer(c, { requireName } = {}) {
  const f = {};
  if ('name' in c || requireName) {
    f.name = text(c.name, 80);
    if (f.name.length < 2) return { error: 'Enter the customer\'s name.' };
  }
  if ('phone' in c) {
    const raw = text(c.phone, 30);
    if (!raw) f.phone = null;
    else {
      f.phone = normalizePhone(raw);
      if (!f.phone) return { error: 'Enter a valid phone number, e.g. 0318 1234567.' };
    }
  }
  if ('business' in c) f.business = text(c.business, 100);
  if ('area' in c) f.area = text(c.area, 60);
  if ('source' in c) {
    if (!SOURCES[c.source]) return { error: 'Pick where the customer came from.' };
    f.source = c.source;
  }
  if ('stage' in c) {
    if (!STAGE_KEYS.includes(c.stage)) return { error: 'Unknown stage.' };
    f.stage = c.stage;
  }
  if ('followUp' in c) {
    const d = text(c.followUp, 10);
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return { error: 'Enter the follow-up date.' };
    f.follow_up = d || null;
  }
  if ('credit' in c) {
    if (c.credit === '' || c.credit == null) f.credit = null;
    else {
      f.credit = Math.round(Number(c.credit));
      if (!(f.credit >= 0 && f.credit <= 50_000_000)) return { error: 'Enter the credit in rupees.' };
    }
  }
  return { fields: f };
}

export async function onRequestGet({ env, request }) {
  const db = env.PRICES_DB;
  if (!db) return adminJson(503, NOT_CONNECTED);
  await ensureCrmTables(db);
  const url = new URL(request.url);
  const stage = url.searchParams.get('stage');
  const due = url.searchParams.get('due') === '1';
  const q = text(url.searchParams.get('q'), 60);
  const today = todayPk();

  const where = [];
  const args = [];
  const arg = v => { args.push(v); return `?${args.length}`; };
  if (STAGE_KEYS.includes(stage)) where.push(`stage = ${arg(stage)}`);
  if (due) where.push(`follow_up IS NOT NULL AND follow_up <= ${arg(today)} AND stage NOT IN ('done', 'lost')`);
  if (q) {
    const like = arg(`%${q.replace(/[%_\\]/g, c => '\\' + c)}%`);
    const digits = q.replace(/\D/g, '');
    const phoneLike = digits.length >= 4 ? ` OR phone LIKE ${arg(`%${digits.replace(/^0/, '')}%`)}` : '';
    where.push(`(name LIKE ${like} ESCAPE '\\' OR business LIKE ${like} ESCAPE '\\' OR area LIKE ${like} ESCAPE '\\'${phoneLike})`);
  }
  const sql = `SELECT id, name, phone, business, area, source, stage, follow_up, credit, created_at, updated_at,
      (SELECT text FROM customer_notes n WHERE n.customer_id = customers.id ORDER BY n.id DESC LIMIT 1) AS last_note
    FROM customers ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY ${due ? 'follow_up ASC,' : ''} updated_at DESC LIMIT 500`;

  const [{ results }, { results: counts }, dueRow] = await Promise.all([
    db.prepare(sql).bind(...args).all(),
    db.prepare(`SELECT stage, COUNT(*) AS n FROM customers GROUP BY stage`).all(),
    db.prepare(`SELECT COUNT(*) AS n FROM customers WHERE follow_up IS NOT NULL AND follow_up <= ?1 AND stage NOT IN ('done', 'lost')`).bind(today).first(),
  ]);
  return adminJson(200, {
    ok: true,
    today,
    stages: STAGES,
    sources: SOURCES,
    counts: Object.fromEntries(counts.map(c => [c.stage, c.n])),
    due: dueRow ? dueRow.n : 0,
    customers: results,
  });
}

export async function onRequestPost({ env, request, data }) {
  const db = env.PRICES_DB;
  if (!db) return adminJson(503, NOT_CONNECTED);
  await ensureCrmTables(db);
  let body;
  try { body = await request.json(); } catch { return adminJson(400, { ok: false, error: 'Invalid request.' }); }

  if (body.action === 'create') {
    const c = body.customer || {};
    const { fields, error } = cleanCustomer({ source: 'other', stage: 'lead', ...c }, { requireName: true });
    if (error) return adminJson(400, { ok: false, error });
    if (fields.phone) {
      const existing = await db.prepare(`SELECT id, name FROM customers WHERE phone = ?1`).bind(fields.phone).first();
      if (existing) return adminJson(409, { ok: false, error: `This number already belongs to ${existing.name}.`, id: existing.id });
    }
    const now = new Date().toISOString();
    const row = await db.prepare(
      `INSERT INTO customers (name, phone, business, area, source, stage, follow_up, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8) RETURNING id`,
    ).bind(fields.name, fields.phone || null, fields.business || '', fields.area || '', fields.source, fields.stage, fields.follow_up || null, now).first();
    const note = text(c.note, 2000);
    if (note) {
      await db.prepare(`INSERT INTO customer_notes (customer_id, kind, text, created_at, created_by) VALUES (?1, 'note', ?2, ?3, ?4)`)
        .bind(row.id, note, now, data.adminEmail).run();
    }
    return adminJson(200, { ok: true, id: row.id });
  }

  if (body.action === 'import') return importLeads(db, body, data.adminEmail);

  return adminJson(400, { ok: false, error: 'Unknown action.' });
}

// { action: 'import', perDay, leads: [{ name, phone, business, area, note, contacted }] }
// Adds outreach leads (e.g. the guest-house lists) and spreads their first
// follow-up over the coming days, `perDay` a day, so the "Follow up now" list
// hands out a few each morning. Numbers already in the CRM are skipped.
const MAX_IMPORT = 300;
async function importLeads(db, body, by) {
  const leads = Array.isArray(body.leads) ? body.leads.slice(0, MAX_IMPORT) : [];
  const perDay = Math.min(50, Math.max(1, Math.round(Number(body.perDay)) || 5));
  const today = todayPk();
  const day = n => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

  const rows = [];
  const skipped = [];
  const seen = new Set();
  for (const l of leads) {
    const { fields, error } = cleanCustomer({
      name: l.name || l.business, phone: l.phone, business: l.business || '', area: l.area || '',
    }, { requireName: true });
    if (error || !fields.phone) { skipped.push({ name: text(l.name || l.business, 80), reason: error || 'No phone number' }); continue; }
    if (seen.has(fields.phone)) continue;
    seen.add(fields.phone);
    rows.push({ ...fields, note: text(l.note, 500), contacted: !!l.contacted });
  }
  if (!rows.length) return adminJson(400, { ok: false, error: 'No leads with a phone number found.', skipped });

  // Already-messaged leads get checked again in 3 days; new ones are spread out.
  let n = 0;
  const now = new Date().toISOString();
  const stmts = rows.map(r => {
    const followUp = r.contacted ? day(3) : day(Math.floor(n++ / perDay));
    return db.prepare(
      `INSERT INTO customers (name, phone, business, area, source, stage, follow_up, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 'outreach', ?5, ?6, ?7, ?7) ON CONFLICT DO NOTHING RETURNING id`,
    ).bind(r.name, r.phone, r.business, r.area, r.contacted ? 'contacted' : 'lead', followUp, now);
  });
  const results = await db.batch(stmts);
  const noteStmts = [];
  let added = 0;
  results.forEach((res, i) => {
    const id = res.results && res.results[0] && res.results[0].id;
    if (!id) return;
    added++;
    const t = ['Imported from the outreach list', rows[i].note].filter(Boolean).join(': ');
    noteStmts.push(db.prepare(`INSERT INTO customer_notes (customer_id, kind, text, created_at, created_by) VALUES (?1, 'system', ?2, ?3, ?4)`)
      .bind(id, t, now, by));
  });
  if (noteStmts.length) await db.batch(noteStmts);
  return adminJson(200, {
    ok: true, added, alreadyThere: rows.length - added, skipped,
    lastDay: n ? day(Math.floor((n - 1) / perDay)) : today,
  });
}

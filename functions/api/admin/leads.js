// WhatsApp sales leads, kept in Cloudflare D1 (binding PRICES_DB). Customer
// details live only in the database, never in the project files.
//
// GET  /api/admin/leads                              all leads, latest message first
// POST /api/admin/leads { action: 'upsert', lead }   add or edit one lead
// POST /api/admin/leads { action: 'import', leads }  add many; stages and notes edited by the team are kept
// POST /api/admin/leads { action: 'delete', id }
import { adminJson } from './_middleware.js';
import { normalizePhone } from '../../_lib/intake.js';

const STAGES = ['new', 'asked', 'needs_value', 'value_sent', 'interested', 'won', 'lost'];
const NOT_CONNECTED = { ok: false, error: 'The leads database (PRICES_DB) is not connected.' };

const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const date = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : '');

const ready = db => db.prepare(
  `CREATE TABLE IF NOT EXISTS leads (id TEXT PRIMARY KEY, phone TEXT, name TEXT, stage TEXT, furniture TEXT,
   quote_id TEXT, note TEXT, last_msg TEXT, follow_up TEXT, needs_reply INTEGER NOT NULL DEFAULT 0, reply TEXT, edited INTEGER NOT NULL DEFAULT 0)`,
).run();

// A lead is keyed by its number; saved WhatsApp contacts that only show a name are keyed by the name.
function clean(l) {
  const phone = normalizePhone(l && l.phone) || '';
  const name = text(l && l.name, 80);
  const id = phone || (name ? `name:${name.toLowerCase()}` : '');
  if (!id) return null;
  return [id, phone, name, STAGES.includes(l.stage) ? l.stage : 'new', text(l.furniture, 80), text(l.quoteId, 20),
    text(l.note, 400), date(l.lastMsg), date(l.followUp), l.needsReply ? 1 : 0, text(l.reply, 600)];
}

const INSERT = `INSERT INTO leads (id, phone, name, stage, furniture, quote_id, note, last_msg, follow_up, needs_reply, reply, edited)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, `;

export async function onRequestGet({ env }) {
  if (!env.PRICES_DB) return adminJson(503, NOT_CONNECTED);
  await ready(env.PRICES_DB);
  const { results } = await env.PRICES_DB.prepare(`SELECT * FROM leads ORDER BY last_msg DESC, id`).all();
  return adminJson(200, { ok: true, leads: results });
}

export async function onRequestPost({ env, request }) {
  if (!env.PRICES_DB) return adminJson(503, NOT_CONNECTED);
  let body;
  try { body = await request.json(); } catch { return adminJson(400, { ok: false, error: 'Invalid request.' }); }
  const db = env.PRICES_DB;
  const bad = error => adminJson(400, { ok: false, error });
  await ready(db);

  if (body.action === 'delete') {
    await db.prepare(`DELETE FROM leads WHERE id = ?1`).bind(text(body.id, 90)).run();
    return adminJson(200, { ok: true });
  }

  if (body.action === 'upsert') {
    const row = clean(body.lead);
    if (!row) return bad('Enter a WhatsApp number or a name.');
    await db.prepare(
      `${INSERT}1) ON CONFLICT(id) DO UPDATE SET name = excluded.name, stage = excluded.stage, furniture = excluded.furniture,
       quote_id = excluded.quote_id, note = excluded.note, last_msg = excluded.last_msg, follow_up = excluded.follow_up, needs_reply = excluded.needs_reply, reply = excluded.reply, edited = 1`,
    ).bind(...row).run();
    return adminJson(200, { ok: true });
  }

  if (body.action === 'import') {
    const rows = (Array.isArray(body.leads) ? body.leads : []).slice(0, 500).map(clean).filter(Boolean);
    if (!rows.length) return bad('No leads to import.');
    const keep = col => `${col} = CASE WHEN leads.edited = 1 THEN leads.${col} ELSE excluded.${col} END`;
    const stmt = db.prepare(
      `${INSERT}0) ON CONFLICT(id) DO UPDATE SET last_msg = MAX(leads.last_msg, excluded.last_msg), needs_reply = excluded.needs_reply,
       ${['name', 'stage', 'furniture', 'quote_id', 'note', 'follow_up', 'reply'].map(keep).join(', ')}`,
    );
    await db.batch(rows.map(r => stmt.bind(...r)));
    return adminJson(200, { ok: true, count: rows.length });
  }

  return bad('Unknown action.');
}

// One customer (CRM).
//
// GET  /api/admin/crm/customers/:id   customer, notes (newest first) and linked quotes
// POST /api/admin/crm/customers/:id
//      { action: 'update', fields: { name, phone, business, area, source, stage, followUp, credit } }
//      { action: 'note', kind: 'note'|'call'|'whatsapp'|'visit', text, followUp? }   followUp '' clears it
//      { action: 'deleteNote', noteId }
//      { action: 'delete' }   removes the customer, notes and quote links (the quotes stay in Drive)
import { adminJson } from '../../_middleware.js';
import { NOTE_KINDS, STAGES, SOURCES, ensureCrmTables } from '../../../../_lib/crm.js';
import { cleanCustomer, text } from '../customers.js';

const NOT_CONNECTED = { ok: false, error: 'The database (PRICES_DB) is not connected.' };

async function load(db, id) {
  return db.prepare(`SELECT * FROM customers WHERE id = ?1`).bind(id).first();
}

export async function onRequestGet({ env, params }) {
  const db = env.PRICES_DB;
  if (!db) return adminJson(503, NOT_CONNECTED);
  await ensureCrmTables(db);
  const id = Number(params.id) || 0;
  const customer = await load(db, id);
  if (!customer) return adminJson(404, { ok: false, error: 'Customer not found.' });
  const [{ results: notes }, { results: quotes }] = await Promise.all([
    db.prepare(`SELECT * FROM customer_notes WHERE customer_id = ?1 ORDER BY id DESC LIMIT 200`).bind(id).all(),
    db.prepare(`SELECT * FROM customer_quotes WHERE customer_id = ?1 ORDER BY created_at DESC`).bind(id).all(),
  ]);
  return adminJson(200, { ok: true, customer, notes, quotes, stages: STAGES, sources: SOURCES });
}

export async function onRequestPost({ env, params, request, data }) {
  const db = env.PRICES_DB;
  if (!db) return adminJson(503, NOT_CONNECTED);
  await ensureCrmTables(db);
  const id = Number(params.id) || 0;
  const customer = await load(db, id);
  if (!customer) return adminJson(404, { ok: false, error: 'Customer not found.' });
  let body;
  try { body = await request.json(); } catch { return adminJson(400, { ok: false, error: 'Invalid request.' }); }
  const now = new Date().toISOString();
  const by = data.adminEmail;
  const sysNote = t => db.prepare(`INSERT INTO customer_notes (customer_id, kind, text, created_at, created_by) VALUES (?1, 'system', ?2, ?3, ?4)`).bind(id, t, now, by);

  if (body.action === 'update') {
    const { fields, error } = cleanCustomer(body.fields || {});
    if (error) return adminJson(400, { ok: false, error });
    const keys = Object.keys(fields);
    if (!keys.length) return adminJson(200, { ok: true });
    if (fields.phone && fields.phone !== customer.phone) {
      const other = await db.prepare(`SELECT name FROM customers WHERE phone = ?1 AND id != ?2`).bind(fields.phone, id).first();
      if (other) return adminJson(409, { ok: false, error: `This number already belongs to ${other.name}.` });
    }
    const sets = keys.map((k, i) => `${k} = ?${i + 1}`);
    const stmts = [db.prepare(`UPDATE customers SET ${sets.join(', ')}, updated_at = ?${keys.length + 1} WHERE id = ?${keys.length + 2}`)
      .bind(...keys.map(k => fields[k]), now, id)];
    if (fields.stage && fields.stage !== customer.stage) {
      const label = k => (STAGES.find(s => s.key === k) || {}).label || k;
      stmts.push(sysNote(`Stage: ${label(customer.stage)} → ${label(fields.stage)}`));
    }
    await db.batch(stmts);
    return adminJson(200, { ok: true });
  }

  if (body.action === 'note') {
    const kind = NOTE_KINDS.includes(body.kind) && body.kind !== 'system' ? body.kind : 'note';
    const t = text(body.text, 2000);
    if (!t) return adminJson(400, { ok: false, error: 'Write what happened first.' });
    const stmts = [db.prepare(`INSERT INTO customer_notes (customer_id, kind, text, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(id, kind, t, now, by)];
    let followUp;
    if ('followUp' in body) {
      const { fields, error } = cleanCustomer({ followUp: body.followUp });
      if (error) return adminJson(400, { ok: false, error });
      followUp = fields.follow_up;
    }
    // Talking to a new lead moves them to "Contacted".
    const stage = customer.stage === 'lead' && kind !== 'note' ? 'contacted' : customer.stage;
    stmts.push(followUp === undefined
      ? db.prepare(`UPDATE customers SET stage = ?1, updated_at = ?2 WHERE id = ?3`).bind(stage, now, id)
      : db.prepare(`UPDATE customers SET stage = ?1, follow_up = ?2, updated_at = ?3 WHERE id = ?4`).bind(stage, followUp, now, id));
    await db.batch(stmts);
    return adminJson(200, { ok: true });
  }

  if (body.action === 'deleteNote') {
    await db.prepare(`DELETE FROM customer_notes WHERE id = ?1 AND customer_id = ?2 AND kind != 'system'`).bind(Number(body.noteId) || 0, id).run();
    return adminJson(200, { ok: true });
  }

  if (body.action === 'delete') {
    await db.batch([
      db.prepare(`DELETE FROM customer_notes WHERE customer_id = ?1`).bind(id),
      db.prepare(`DELETE FROM customer_quotes WHERE customer_id = ?1`).bind(id),
      db.prepare(`DELETE FROM customers WHERE id = ?1`).bind(id),
    ]);
    console.log(JSON.stringify({ crmDeleted: id, by }));
    return adminJson(200, { ok: true });
  }

  return adminJson(400, { ok: false, error: 'Unknown action.' });
}

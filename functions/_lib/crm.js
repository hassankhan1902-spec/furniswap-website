// Customer records (CRM), kept in Cloudflare D1 (binding PRICES_DB), next to
// the rates. Customer names and numbers live only in the database, never in
// the project files.
//
// Tables (created on first use):
//   customers(id, name, phone, business, area, source, stage, follow_up, credit,
//             created_at, updated_at)            phone is unique when set
//   customer_notes(id, customer_id, kind, text, created_at, created_by)
//   customer_quotes(folder_id, customer_id, quote_id, status, credit, created_at)
//
// Website uploads and "+ New quote" create or update a customer automatically
// (linkSubmission); approving a quote moves the customer to "Quoted" (quoteUpdated).
//
// Follow-up dates are set automatically, so the "Follow up now" list and the
// daily team email always show who to message next:
//   photos received → today (quote them)        quote approved → today (send it)
//   quote sent      → in QUOTE_FOLLOW_UP_DAYS days (have they decided?)

export const STAGES = [
  { key: 'lead', label: 'New lead' },
  { key: 'contacted', label: 'Contacted' },
  { key: 'photos', label: 'Photos received' },
  { key: 'quoted', label: 'Quoted' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'done', label: 'Swap done' },
  { key: 'lost', label: 'Lost' },
];
export const STAGE_KEYS = STAGES.map(s => s.key);

export const SOURCES = {
  website: 'Website',
  sales: 'Team quote',
  instagram: 'Instagram',
  facebook: 'Facebook',
  whatsapp: 'WhatsApp',
  outreach: 'Outreach',
  referral: 'Referral',
  walkin: 'Walk-in',
  other: 'Other',
};

export const QUOTE_FOLLOW_UP_DAYS = 2;

// Today's date in Pakistan (UTC+5), plus `days`, as YYYY-MM-DD.
export function pkDate(days = 0) {
  return new Date(Date.now() + 5 * 3600 * 1000 + days * 86400 * 1000).toISOString().slice(0, 10);
}

export const NOTE_KINDS = ['note', 'call', 'whatsapp', 'visit', 'system'];

let ready = false;

export async function ensureCrmTables(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT,
      business TEXT NOT NULL DEFAULT '',
      area TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'other',
      stage TEXT NOT NULL DEFAULT 'lead',
      follow_up TEXT,
      credit INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL)`),
    db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS customers_phone ON customers(phone) WHERE phone IS NOT NULL`),
    db.prepare(`CREATE INDEX IF NOT EXISTS customers_follow_up ON customers(follow_up)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS customer_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note',
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL DEFAULT '')`),
    db.prepare(`CREATE INDEX IF NOT EXISTS customer_notes_customer ON customer_notes(customer_id)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS customer_quotes (
      folder_id TEXT PRIMARY KEY,
      customer_id INTEGER NOT NULL,
      quote_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new',
      credit INTEGER,
      created_at TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS customer_quotes_customer ON customer_quotes(customer_id)`),
  ]);
  ready = true;
}

const order = key => STAGE_KEYS.indexOf(key);

// The stage a customer moves to automatically: only forward, never out of
// Accepted / Swap done; a "Lost" customer who sends photos again is back in.
function autoStage(current, target) {
  if (current === 'lost') return target;
  if (current === 'accepted' || current === 'done') return current;
  return order(target) > order(current) ? target : current;
}

// Called after a website upload or "+ New quote" is saved. Never throws.
export async function linkSubmission(env, { name, phone, source, quoteId, folderId, createdBy = '' }) {
  const db = env.PRICES_DB;
  if (!db || !phone) return;
  try {
    await ensureCrmTables(db);
    const now = new Date().toISOString();
    let row = await db.prepare(`SELECT id, stage FROM customers WHERE phone = ?1`).bind(phone).first();
    if (!row) {
      const res = await db.prepare(
        `INSERT INTO customers (name, phone, source, stage, created_at, updated_at) VALUES (?1, ?2, ?3, 'photos', ?4, ?4)
         ON CONFLICT DO NOTHING RETURNING id, stage`,
      ).bind(name, phone, source === 'sales' ? 'sales' : 'website', now).first();
      row = res || await db.prepare(`SELECT id, stage FROM customers WHERE phone = ?1`).bind(phone).first();
    }
    if (!row) return;
    const stage = autoStage(row.stage, 'photos');
    await db.batch([
      db.prepare(`UPDATE customers SET stage = ?1, follow_up = COALESCE(follow_up, ?4), updated_at = ?2 WHERE id = ?3`)
        .bind(stage, now, row.id, pkDate()),
      db.prepare(`INSERT OR IGNORE INTO customer_quotes (folder_id, customer_id, quote_id, status, created_at) VALUES (?1, ?2, ?3, 'new', ?4)`)
        .bind(folderId, row.id, quoteId, now),
      db.prepare(`INSERT INTO customer_notes (customer_id, kind, text, created_at, created_by) VALUES (?1, 'system', ?2, ?3, ?4)`)
        .bind(row.id, `${source === 'sales' ? 'Team saved a quote' : 'Sent photos on the website'} (${quoteId})`, now, createdBy),
    ]);
  } catch (err) {
    console.error('crm link failed:', err && err.stack ? err.stack : err);
  }
}

// Called when a quote is approved, sent or reopened. Never throws.
export async function quoteUpdated(env, folderId, { status, credit, by = '' }) {
  const db = env.PRICES_DB;
  if (!db) return;
  try {
    await ensureCrmTables(db);
    const link = await db.prepare(
      `SELECT q.customer_id, q.quote_id, c.stage FROM customer_quotes q JOIN customers c ON c.id = q.customer_id WHERE q.folder_id = ?1`,
    ).bind(folderId).first();
    if (!link) return;
    const now = new Date().toISOString();
    const stmts = [
      credit === undefined
        ? db.prepare(`UPDATE customer_quotes SET status = ?1 WHERE folder_id = ?2`).bind(status, folderId)
        : db.prepare(`UPDATE customer_quotes SET status = ?1, credit = ?2 WHERE folder_id = ?3`).bind(status, credit, folderId),
    ];
    if (status === 'approved' || status === 'sent') {
      const stage = autoStage(link.stage, 'quoted');
      // Approved: send it today. Sent: check back in a couple of days.
      // Customers who already accepted (or finished) keep their own date.
      const followUp = stage !== 'quoted' ? null : pkDate(status === 'sent' ? QUOTE_FOLLOW_UP_DAYS : 0);
      stmts.push(db.prepare(
        `UPDATE customers SET stage = ?1, follow_up = COALESCE(?4, follow_up), ${credit === undefined ? '' : 'credit = ?5, '}updated_at = ?2 WHERE id = ?3`,
      ).bind(...[stage, now, link.customer_id, followUp, ...(credit === undefined ? [] : [credit])]));
      const text = status === 'approved'
        ? `Quote ${link.quote_id} approved: Rs ${Number(credit).toLocaleString('en-PK')}`
        : `Quote ${link.quote_id} sent to the customer`;
      stmts.push(db.prepare(`INSERT INTO customer_notes (customer_id, kind, text, created_at, created_by) VALUES (?1, 'system', ?2, ?3, ?4)`)
        .bind(link.customer_id, text, now, by));
    }
    await db.batch(stmts);
  } catch (err) {
    console.error('crm quote update failed:', err && err.stack ? err.stack : err);
  }
}

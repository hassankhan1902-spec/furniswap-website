// The daily business report: what happened in the last 24 hours and who to
// message today. Built from the CRM tables in D1 (see crm.js).
//
// Used by the morning email (POST /api/internal/daily-report, called by the
// pricer Worker's daily cron) and the "Today" panel on the Customers page
// (GET /api/admin/crm/report).
import { STAGES, ensureCrmTables, pkDate } from './crm.js';

const ACTIVE = `stage NOT IN ('done', 'lost')`;

export async function buildDailyReport(db) {
  await ensureCrmTables(db);
  const today = pkDate();
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const count = (sql, ...args) => db.prepare(sql).bind(...args).first().then(r => (r ? r.n : 0));
  const noteCount = like => count(
    `SELECT COUNT(*) AS n FROM customer_notes WHERE kind = 'system' AND created_at >= ?1 AND text LIKE ?2`, since, like);

  const [
    { results: stageCounts }, { results: newBySource }, { results: due },
    approved, sent, swapsDone, messages, noNextStep, outreachDue,
  ] = await Promise.all([
    db.prepare(`SELECT stage, COUNT(*) AS n FROM customers GROUP BY stage`).all(),
    db.prepare(`SELECT source, COUNT(*) AS n FROM customers WHERE created_at >= ?1 GROUP BY source`).bind(since).all(),
    db.prepare(`SELECT id, name, phone, business, area, source, stage, follow_up, credit FROM customers
      WHERE follow_up IS NOT NULL AND follow_up <= ?1 AND ${ACTIVE} AND source != 'outreach'
      ORDER BY follow_up ASC, updated_at ASC LIMIT 40`).bind(today).all(),
    noteCount('Quote % approved%'),
    noteCount('Quote % sent to the customer'),
    noteCount('Stage: % → Swap done'),
    count(`SELECT COUNT(*) AS n FROM customer_notes WHERE kind IN ('whatsapp', 'call', 'visit') AND created_at >= ?1`, since),
    count(`SELECT COUNT(*) AS n FROM customers WHERE follow_up IS NULL AND stage IN ('contacted', 'photos', 'quoted', 'accepted')`),
    count(`SELECT COUNT(*) AS n FROM customers WHERE follow_up IS NOT NULL AND follow_up <= ?1 AND ${ACTIVE} AND source = 'outreach'`, today),
  ]);

  const counts = Object.fromEntries(stageCounts.map(r => [r.stage, r.n]));
  return {
    today,
    stages: STAGES.map(s => ({ ...s, n: counts[s.key] || 0 })),
    last24h: {
      newCustomers: newBySource.reduce((a, r) => a + r.n, 0),
      newBySource: Object.fromEntries(newBySource.map(r => [r.source, r.n])),
      quotesApproved: approved,
      quotesSent: sent,
      swapsDone,
      messagesLogged: messages,
    },
    due,            // customers (not outreach leads) to message today, oldest first
    outreachDue,    // how many outreach leads are due today
    noNextStep,     // active customers with no follow-up date at all
  };
}

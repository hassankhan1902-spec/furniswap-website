// The daily business report: what happened in the last 24 hours and who to
// message today. Built from the CRM tables in D1 (see crm.js).
//
// buildDailyReport feeds the "Today" panel on the Customers page (GET
// /api/admin/crm/report). buildTeamReport adds the quotes and the content plan for
// the 1 PM team email (POST /api/internal/daily-report, called by the pricer
// Worker's daily cron).
import { STAGES, ensureCrmTables, pkDate } from './crm.js';
import { getAccessToken, hasGoogleCredentials, listSubmissionFolders } from './drive.js';
import { STALE_PRICING_MS } from './pricing.js';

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

// A new upload is normally priced within minutes; after this it counts as stuck.
const STUCK_NEW_MS = 30 * 60 * 1000;
const MAX_QUOTE_PAGES = 5;

export async function buildTeamReport(env) {
  const [report, quotes, plan] = await Promise.all([
    buildDailyReport(env.PRICES_DB), openQuotes(env), contentPlan(env.PRICES_DB),
  ]);
  return { ...report, quotes, plan };
}

// Quotes that still need someone, oldest first. The Drive folders hold the true
// status. Returns null when Drive can't be read, so the email can say so instead
// of showing zeros.
async function openQuotes(env) {
  if (!hasGoogleCredentials(env)) return null;
  try {
    const token = await getAccessToken(env);
    const files = [];
    let pageToken = '';
    for (let i = 0; i < MAX_QUOTE_PAGES; i++) {
      const page = await listSubmissionFolders(env, token, { statuses: ['new', 'pricing', 'priced', 'failed', 'approved'], pageSize: 100, pageToken });
      files.push(...page.files);
      pageToken = page.nextPageToken;
      if (!pageToken) break;
    }
    return sortQuotes(files, Date.now());
  } catch (err) {
    console.error('team report: quotes not read:', err && err.stack ? err.stack : err);
    return null;
  }
}

export function sortQuotes(files, now) {
  const out = { toApprove: [], notSent: [], stuck: [] };
  for (const f of files) {
    const p = f.appProperties || {};
    const age = now - Date.parse(f.createdTime);
    const item = { name: f.name || p.fsId || 'Quote', days: Math.floor(age / 86400000) };
    if (p.status === 'priced') out.toApprove.push(item);
    else if (p.status === 'approved') out.notSent.push(item);
    else if (p.status === 'failed'
      || (p.status === 'new' && age > STUCK_NEW_MS)
      || (p.status === 'pricing' && now - Number(p.pricingStartedAt || 0) > STALE_PRICING_MS)) out.stuck.push(item);
  }
  for (const list of Object.values(out)) list.sort((a, b) => b.days - a.days);
  return out;
}

// Planned posts and reels for today and tomorrow, from the content_plan table:
//   content_plan(day TEXT 'YYYY-MM-DD', kind TEXT 'post'|'reel', title TEXT)
// Returns null while that table does not exist (this code never creates it).
async function contentPlan(db) {
  try {
    const { results } = await db.prepare(
      `SELECT day, kind, title FROM content_plan WHERE day IN (?1, ?2) ORDER BY day, title`,
    ).bind(pkDate(), pkDate(1)).all();
    return results;
  } catch (err) {
    if (!/no such table/i.test(String(err && err.message))) console.error('team report: plan not read:', err);
    return null;
  }
}

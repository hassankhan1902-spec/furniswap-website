// GET /api/admin/crm/report   the daily report (see functions/_lib/report.js),
// shown as the "Today" panel on the Customers page.
import { adminJson } from '../_middleware.js';
import { buildDailyReport } from '../../../_lib/report.js';

export async function onRequestGet({ env }) {
  if (!env.PRICES_DB) return adminJson(503, { ok: false, error: 'The database (PRICES_DB) is not connected.' });
  return adminJson(200, { ok: true, report: await buildDailyReport(env.PRICES_DB) });
}

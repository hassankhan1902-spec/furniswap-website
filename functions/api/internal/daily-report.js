// POST /api/internal/daily-report
// Called by the pricer Worker's morning cron (08:00 Pakistan time): emails the
// owner yesterday's numbers and today's follow-up list.
import { internalJson } from './_middleware.js';
import { buildDailyReport } from '../../_lib/report.js';
import { hasEmailConfig, sendDailyReport } from '../../_lib/notify.js';

export async function onRequestPost({ env }) {
  if (!env.PRICES_DB) return internalJson(503, { ok: false, code: 'no_db' });
  if (!hasEmailConfig(env)) return internalJson(503, { ok: false, code: 'email_not_configured' });
  const report = await buildDailyReport(env.PRICES_DB);
  const sent = await sendDailyReport(env, report);
  return internalJson(sent ? 200 : 502, { ok: sent, due: report.due.length });
}

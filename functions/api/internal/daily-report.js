// POST /api/internal/daily-report
// Called by the pricer Worker's daily cron (13:00 Pakistan time): emails the owner
// the team report, one section per expert.
import { internalJson } from './_middleware.js';
import { buildTeamReport } from '../../_lib/report.js';
import { hasEmailConfig, sendDailyReport } from '../../_lib/notify.js';

export async function onRequestPost({ env }) {
  if (!env.PRICES_DB) return internalJson(503, { ok: false, code: 'no_db' });
  if (!hasEmailConfig(env)) return internalJson(503, { ok: false, code: 'email_not_configured' });
  const report = await buildTeamReport(env);
  const sent = await sendDailyReport(env, report);
  return internalJson(sent ? 200 : 502, { ok: sent, due: report.due.length });
}

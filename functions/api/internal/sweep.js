// POST /api/internal/sweep
// Safety net, called by the pricer Worker's cron every 10 minutes: queues every
// submission that is still "new" or whose pricing stalled (e.g. a lost message).
import { internalJson } from './_middleware.js';
import { getAccessToken, listSubmissionFolders } from '../../_lib/drive.js';
import { STALE_PRICING_MS } from '../../_lib/pricing.js';

const MAX_PER_SWEEP = 50;

export async function onRequestPost({ env }) {
  if (!env.PRICING_QUEUE) return internalJson(503, { ok: false, code: 'no_queue' });
  const token = await getAccessToken(env);
  const now = Date.now();
  const { files } = await listSubmissionFolders(env, token, { statuses: ['new', 'pricing'], pageSize: 100 });
  const due = files.filter(f => {
    const p = f.appProperties || {};
    // Leave very fresh uploads to their own queue message.
    if (p.status === 'new') return now - Date.parse(f.createdTime) > 2 * 60 * 1000;
    return now - Number(p.pricingStartedAt || 0) > STALE_PRICING_MS;
  }).slice(0, MAX_PER_SWEEP);
  if (due.length) await env.PRICING_QUEUE.sendBatch(due.map(f => ({ body: { folderId: f.id, force: true, from: 'sweep' } })));
  return internalJson(200, { ok: true, queued: due.length });
}

// POST /api/internal/price   { folderId }
// Prices one submission. Called by the pricer Worker for each queue message;
// the Worker stays connected until this finishes, so there is no 30-second
// background limit. Status codes tell the Worker whether to retry:
//   200 done or nothing to do · 404 gone · 5xx try again later.
import { internalJson } from './_middleware.js';
import { priceSubmission } from '../../_lib/pricing.js';

const NO_RETRY = new Set(['busy', 'already_approved', 'no_submission']);

export async function onRequestPost({ request, env }) {
  const body = await request.json().catch(() => null);
  const folderId = body && body.folderId;
  if (!/^[A-Za-z0-9_-]{10,}$/.test(folderId || '')) return internalJson(400, { ok: false, code: 'bad_folder' });
  try {
    const quote = await priceSubmission(env, folderId, { force: body.force === true });
    return internalJson(200, { ok: true, min: quote.credit.minCredit, max: quote.credit.maxCredit });
  } catch (err) {
    const code = (err && err.code) || 'internal';
    if (code.startsWith('drive:404')) return internalJson(404, { ok: false, code });
    // Nothing to gain from retrying these; the folder already shows the error.
    if (NO_RETRY.has(code)) return internalJson(200, { ok: false, code });
    // 429 = out of daily AI allowance (retry much later); 503 = try again soon.
    if (code === 'ai:quota') return internalJson(429, { ok: false, code });
    return internalJson(503, { ok: false, code });
  }
}

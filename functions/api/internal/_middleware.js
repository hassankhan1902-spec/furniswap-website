// /api/internal/* is called only by the furniswap-pricer Worker (workers/pricer/).
// It is not behind Cloudflare Access, so every request must carry the shared
// INTERNAL_KEY secret (set on both this Pages project and the Worker).
import { hasGoogleCredentials } from '../../_lib/drive.js';

export async function onRequest(context) {
  const { request, env } = context;
  if (!env.INTERNAL_KEY || !(await sameSecret(request.headers.get('x-internal-key') || '', env.INTERNAL_KEY))) {
    return internalJson(404, { ok: false });
  }
  if (request.method !== 'POST') return internalJson(405, { ok: false });
  // The daily report still goes out without Drive (it says the quotes could not be read).
  const needsDrive = !new URL(request.url).pathname.endsWith('/daily-report');
  if (needsDrive && !hasGoogleCredentials(env)) return internalJson(503, { ok: false, code: 'google_not_configured' });
  try {
    return await context.next();
  } catch (err) {
    console.error('internal api failed:', err && err.stack ? err.stack : err);
    return internalJson(500, { ok: false, code: (err && err.code) || 'internal' });
  }
}

export function internalJson(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

// Constant-time comparison of two strings via their SHA-256 digests.
async function sameSecret(given, expected) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

// POST /api/admin-login   { password }   → sets the admin session cookie
// DELETE /api/admin-login                → signs out
// Outside /api/admin so its middleware (which requires the cookie) doesn't apply.
import {
  passwordConfigured, passwordMatches, sessionCookie, clearCookie, lockedMinutes, recordFail, clearFails,
} from '../_lib/adminauth.js';

const json = (status, body, cookie) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {}) },
});

export async function onRequestPost({ request, env }) {
  if (!passwordConfigured(env)) return json(503, { ok: false, code: 'password_not_set', error: 'The admin password has not been set up yet.' });
  // Only from our own pages.
  const origin = request.headers.get('Origin') || '';
  const host = new URL(request.url).host;
  if (origin && new URL(origin).host !== host) return json(403, { ok: false, error: 'Not allowed.' });

  const wait = await lockedMinutes(env, request);
  if (wait) return json(429, { ok: false, error: `Too many wrong passwords. Try again in ${wait} minute${wait > 1 ? 's' : ''}.` });

  let body = {};
  try { body = await request.json(); } catch { /* empty */ }
  const typed = String(body.password || '').slice(0, 200);
  if (typed && await passwordMatches(env, typed)) {
    await clearFails(env, request);
    return json(200, { ok: true }, await sessionCookie(env));
  }
  await recordFail(env, request);
  await new Promise(r => setTimeout(r, 800)); // slow down guessing
  return json(401, { ok: false, error: 'Wrong password.' });
}

export async function onRequestDelete() {
  return json(200, { ok: true }, clearCookie());
}

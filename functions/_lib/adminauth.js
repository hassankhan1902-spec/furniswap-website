// Password sign-in for the admin panel (/admin and /api/admin/*).
//
// One shared password, stored as the Cloudflare Pages secret ADMIN_PASSWORD
// (Settings → Variables and Secrets). Nobody else stores or sees it. After a
// correct password the browser gets a signed cookie valid for 12 hours.
// Changing ADMIN_PASSWORD signs everyone out, because the cookie is signed with it.
//
// Wrong passwords are limited per visitor (hashed IP) using the D1 database
// PRICES_DB: after MAX_FAILS in an hour, that visitor must wait.

export const COOKIE = 'fs_admin';
const SESSION_SECONDS = 12 * 60 * 60;
const MAX_FAILS = 8;           // wrong passwords per visitor per hour
const WINDOW_MS = 60 * 60 * 1000;
const enc = new TextEncoder();

export const passwordConfigured = env => typeof env.ADMIN_PASSWORD === 'string' && env.ADMIN_PASSWORD.length >= 8;

async function hmacHex(keyText, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(keyText), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const sessionKey = env => `furniswap-admin-session-v1|${env.ADMIN_PASSWORD}`;

// Equal-time comparison of two hex strings of the same length.
function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function readCookie(request, name) {
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}

// { ok: true } for a valid, unexpired session cookie; otherwise { ok: false, status, error, code }.
export async function verifyAdminSession(request, env) {
  if (!passwordConfigured(env)) return { ok: false, status: 503, code: 'password_not_set', error: 'The admin password has not been set up yet.' };
  const raw = readCookie(request, COOKIE);
  if (!raw) return { ok: false, status: 401, code: 'login_required', error: 'Please enter the admin password.' };
  const [expText, sig] = raw.split('.');
  const exp = Number(expText);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return { ok: false, status: 401, code: 'login_required', error: 'Your sign-in expired. Please enter the password again.' };
  const expected = await hmacHex(sessionKey(env), `session:${exp}`);
  if (!sameHex(sig, expected)) return { ok: false, status: 401, code: 'login_required', error: 'Please enter the admin password.' };
  return { ok: true };
}

export async function sessionCookie(env) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const sig = await hmacHex(sessionKey(env), `session:${exp}`);
  return `${COOKIE}=${exp}.${sig}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict`;
}

export const clearCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;

// Compares the typed password with ADMIN_PASSWORD without leaking timing.
export async function passwordMatches(env, typed) {
  const k = 'furniswap-admin-compare-v1';
  const [a, b] = await Promise.all([hmacHex(k, String(typed || '')), hmacHex(k, env.ADMIN_PASSWORD)]);
  return sameHex(a, b);
}

// ---- wrong-password limit (D1)

async function visitorKey(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  return (await hmacHex('furniswap-admin-login-ip-v1', ip)).slice(0, 32);
}

async function table(env) {
  await env.PRICES_DB.prepare(
    `CREATE TABLE IF NOT EXISTS admin_login_fails (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL)`,
  ).run();
}

// Returns minutes to wait (> 0) when this visitor is locked out, else 0.
export async function lockedMinutes(env, request) {
  if (!env.PRICES_DB) return 0;
  await table(env);
  const row = await env.PRICES_DB.prepare(`SELECT count, window_start FROM admin_login_fails WHERE key = ?1`).bind(await visitorKey(request)).first();
  if (!row || Date.now() - row.window_start > WINDOW_MS || row.count < MAX_FAILS) return 0;
  return Math.max(1, Math.ceil((row.window_start + WINDOW_MS - Date.now()) / 60000));
}

export async function recordFail(env, request) {
  if (!env.PRICES_DB) return;
  await table(env);
  const key = await visitorKey(request);
  const now = Date.now();
  await env.PRICES_DB.prepare(
    `INSERT INTO admin_login_fails (key, count, window_start) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN ?2 - admin_login_fails.window_start > ?3 THEN 1 ELSE admin_login_fails.count + 1 END,
       window_start = CASE WHEN ?2 - admin_login_fails.window_start > ?3 THEN ?2 ELSE admin_login_fails.window_start END`,
  ).bind(key, now, WINDOW_MS).run();
}

export async function clearFails(env, request) {
  if (!env.PRICES_DB) return;
  await table(env);
  await env.PRICES_DB.prepare(`DELETE FROM admin_login_fails WHERE key = ?1`).bind(await visitorKey(request)).run();
}

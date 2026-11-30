// POST /api/photo-check   { image: "data:image/jpeg;base64,...", typeKey }
// Public (used by the quote form while a customer adds photos). The AI says
// which shot a photo is and whether it's usable; the form turns that into a
// tip. It never blocks an upload: any problem returns { ok: false } and the
// form falls back to its own browser checks.
//
// Free-tier guards (counters in D1 table photo_checks, binding PRICES_DB):
//   - 40 checks per visitor per day (key = SHA-256 of IP + day + INTERNAL_KEY; no raw IPs stored)
//   - 3,000 AI units per day for all checks together
//   - only from furniswap.pk pages (and preview builds), images ≤ 150 KB
import { BENCHMARKS } from '../_lib/valuation.js';
import { aiEnabled, currentModel } from '../_lib/pricing.js';
import { checkPhoto } from '../_lib/photocheck.js';

const PER_VISITOR_PER_DAY = 40;
const DAILY_NEURON_BUDGET = 3000;
const MAX_IMAGE_CHARS = 200 * 1024; // base64 of ~150 KB
const ALLOWED_ORIGIN = /^https:\/\/((www\.)?furniswap\.pk|([a-z0-9-]+\.)?furniswap-website\.pages\.dev)$/;

function reply(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost({ request, env, waitUntil }) {
  const origin = request.headers.get('Origin') || '';
  if (!ALLOWED_ORIGIN.test(origin)) return reply(403, { ok: false, code: 'origin' });
  if (!aiEnabled(env) || !env.PRICES_DB) return reply(200, { ok: false, code: 'off' });

  let body;
  try { body = await request.json(); } catch { return reply(400, { ok: false, code: 'bad_request' }); }
  const image = String((body && body.image) || '');
  const typeKey = BENCHMARKS[body && body.typeKey] ? body.typeKey : 'other';
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > MAX_IMAGE_CHARS) {
    return reply(400, { ok: false, code: 'bad_image' });
  }

  const db = env.PRICES_DB;
  const day = new Date().toISOString().slice(0, 10);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const visitorKey = 'v:' + (await sha256(`${ip}|${day}|${env.INTERNAL_KEY || 'furniswap'}`)).slice(0, 32);
  const budgetKey = 'budget:' + day;

  // Count this check for the visitor, and read today's AI spend.
  const [visitor, budget] = await Promise.all([
    db.prepare(`INSERT INTO photo_checks (key, day, count) VALUES (?1, ?2, 1)
                ON CONFLICT(key) DO UPDATE SET count = count + 1 RETURNING count`).bind(visitorKey, day).first('count'),
    db.prepare(`SELECT count FROM photo_checks WHERE key = ?1`).bind(budgetKey).first('count'),
  ]);
  if (visitor > PER_VISITOR_PER_DAY) return reply(200, { ok: false, code: 'limit' });
  if ((budget || 0) >= DAILY_NEURON_BUDGET) return reply(200, { ok: false, code: 'budget' });

  try {
    const { result, neurons } = await checkPhoto(env, image, typeKey, currentModel(env));
    const tidy = db.batch([
      db.prepare(`INSERT INTO photo_checks (key, day, count) VALUES (?1, ?2, ?3)
                  ON CONFLICT(key) DO UPDATE SET count = count + ?3`).bind(budgetKey, day, neurons),
      // Old counters are useless after their day.
      db.prepare(`DELETE FROM photo_checks WHERE day < ?1`).bind(day),
    ]);
    if (typeof waitUntil === 'function') waitUntil(tidy.catch(() => {})); else await tidy;
    return reply(200, { ok: true, result, neurons: Math.round(neurons * 10) / 10 });
  } catch (err) {
    console.error('photo-check failed:', err && err.message);
    return reply(200, { ok: false, code: 'ai_error' });
  }
}

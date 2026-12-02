// Cloudflare Pages Function: POST /api/quote-upload
//
// Receives the photo-quote form (name, phone, compressed photos), creates a
// folder per submission in Google Drive and stores the photos plus a
// submission.json there (functions/_lib/intake.js). Then starts AI pricing in
// the background (functions/_lib/pricing.js); if that doesn't finish, the admin
// page retries it.
//
// Environment variables (Cloudflare Pages → Settings → Variables and Secrets):
//   GOOGLE_CLIENT_ID       OAuth client ID          (required)
//   GOOGLE_CLIENT_SECRET   OAuth client secret      (required, secret)
//   GOOGLE_REFRESH_TOKEN   refresh token, drive.file scope (required, secret)
//   DRIVE_ROOT_FOLDER_ID   optional; if unset, a "FurniSwap Quotes" folder is
//                          found or created in the account's My Drive
//   TURNSTILE_SECRET       optional; when set, a valid Turnstile token is required
//   AI (binding)           optional Workers AI binding; when set, uploads are priced automatically
//   PRICING_QUEUE (binding) optional queue "furniswap-pricing"; uploads are priced by the
//                          furniswap-pricer Worker (workers/pricer/) instead of in this request
//   INTERNAL_KEY           secret shared with that Worker (see functions/api/internal/)
//   NOTIFY_EMAIL_TO, CF_ACCOUNT_ID, CF_EMAIL_API_TOKEN
//                          optional; when set, each upload emails the owner (see _lib/notify.js)

import { hasGoogleCredentials } from '../_lib/drive.js';
import {
  MAX_PHOTOS, MAX_PHOTO_BYTES, parseItems, makeId, cleanName, normalizePhone, parsePhotoMetas, checkPhotos, saveSubmission,
} from '../_lib/intake.js';

export async function onRequestPost({ request, env, waitUntil }) {
  try {
    if (!hasGoogleCredentials(env)) {
      console.error('quote-upload: Google credentials are not configured');
      return json(503, 'Photo upload is not available yet. Please send your photos on WhatsApp.');
    }

    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_PHOTOS * MAX_PHOTO_BYTES + 64 * 1024) {
      return json(413, 'Photos are too large. Please try fewer photos.');
    }

    let form;
    try {
      form = await request.formData();
    } catch {
      return json(400, 'Invalid form submission.');
    }

    // Honeypot: real visitors never fill this hidden field.
    if (String(form.get('website') || '').trim()) {
      return json(200, null, { ok: true, id: makeId() });
    }

    if (env.TURNSTILE_SECRET) {
      const token = String(form.get('cf-turnstile-response') || '');
      const ip = request.headers.get('CF-Connecting-IP') || '';
      if (!(await verifyTurnstile(env.TURNSTILE_SECRET, token, ip))) {
        return json(403, 'Security check failed. Please refresh the page and try again.');
      }
    }

    const name = cleanName(form.get('name'));
    if (!name) return json(400, 'Please enter your name.');

    const phone = normalizePhone(form.get('phone'));
    if (!phone) return json(400, 'Please enter a valid WhatsApp number.');

    const lang = form.get('lang') === 'ur' ? 'ur' : 'en';

    const photos = form.getAll('photos').filter(f => typeof f === 'object' && f && 'arrayBuffer' in f);
    // Items (per-item form). Older pages send no "items": one item, all photos.
    const items = parseItems(form.get('items'));
    const photoItems = form.getAll('photo_item').map(n => Number(n));
    const problem = checkPhotos(photos, items, photoItems);
    if (problem) return json(problem.includes('too large') ? 413 : 400, problem);

    const { id } = await saveSubmission(env, {
      name, phone, lang, items, photos, photoItems,
      metas: parsePhotoMetas(form.getAll('photo_meta')),
      source: 'website', waitUntil,
    });
    return json(200, null, { ok: true, id });
  } catch (err) {
    console.error('quote-upload failed:', err && err.stack ? err.stack : err);
    // Short, non-sensitive failure code (e.g. "google_auth:invalid_grant", "drive:403")
    // so problems can be diagnosed from the browser's network tab.
    const code = (err && err.code) || 'internal';
    return json(500, null, {
      ok: false,
      error: 'Something went wrong while saving your photos. Please try again or send them on WhatsApp.',
      code,
    });
  }
}

// ---------------------------------------------------------------- helpers

function json(status, error, body) {
  return new Response(JSON.stringify(body || { ok: false, error }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function verifyTurnstile(secret, token, ip) {
  if (!token) return false;
  const body = new FormData();
  body.append('secret', secret);
  body.append('response', token);
  if (ip) body.append('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
  const data = await res.json().catch(() => ({}));
  return data.success === true;
}

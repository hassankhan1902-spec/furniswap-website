// POST /api/admin/new-quote   (multipart form, same fields as the public form)
// The sales team's "+ New quote" button: saves a quote for a customer straight
// from the admin page. Behind the same Cloudflare Access login as the rest of
// /api/admin. Saved exactly like a website upload, but marked source "sales".
import { adminJson } from './_middleware.js';
import {
  MAX_PHOTOS, MAX_PHOTO_BYTES, parseItems, cleanName, normalizePhone, parsePhotoMetas, checkPhotos, saveSubmission,
} from '../../_lib/intake.js';

export async function onRequestPost({ request, env, data, waitUntil }) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_PHOTOS * MAX_PHOTO_BYTES + 64 * 1024) {
    return adminJson(413, { ok: false, error: 'Photos are too large. Try fewer photos.' });
  }
  let form;
  try {
    form = await request.formData();
  } catch {
    return adminJson(400, { ok: false, error: 'Invalid form.' });
  }

  const name = cleanName(form.get('name'));
  if (!name) return adminJson(400, { ok: false, error: 'Enter the customer\'s name.' });
  const phone = normalizePhone(form.get('phone'));
  if (!phone) return adminJson(400, { ok: false, error: 'Enter a valid WhatsApp number, e.g. 0318 1234567.' });

  const photos = form.getAll('photos').filter(f => typeof f === 'object' && f && 'arrayBuffer' in f);
  const items = parseItems(form.get('items'));
  if (!items) return adminJson(400, { ok: false, error: 'Add at least one item.' });
  const photoItems = form.getAll('photo_item').map(n => Number(n));
  const problem = checkPhotos(photos, items, photoItems);
  if (problem) return adminJson(problem.includes('too large') ? 413 : 400, { ok: false, error: problem });

  const { id, folderId } = await saveSubmission(env, {
    name, phone, lang: form.get('lang') === 'ur' ? 'ur' : 'en', items, photos, photoItems,
    metas: parsePhotoMetas(form.getAll('photo_meta')),
    source: 'sales', createdBy: data.adminEmail, waitUntil,
  });
  console.log(JSON.stringify({ salesQuote: id, by: data.adminEmail }));
  return adminJson(200, { ok: true, id, folderId, name });
}

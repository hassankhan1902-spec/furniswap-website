// Saving a new photo-quote submission: the shared code behind the public form
// (functions/api/quote-upload.js) and the admin "+ New quote" button
// (functions/api/admin/new-quote.js).
//
// Creates one Google Drive folder per submission (photos + submission.json),
// emails the owner, and starts AI pricing (through the pricing queue when set up).

import {
  FOLDER_MIME, getAccessToken, getRootFolderId, driveCreate, driveUpload,
} from './drive.js';
import { aiEnabled, priceSubmission } from './pricing.js';
import { BENCHMARKS } from './valuation.js';
import { sendUploadNotification } from './notify.js';
import { linkSubmission } from './crm.js';

// Each photo saved to Drive is one outside request, and the free plan allows
// 50 per request, so the total stays at 30 photos.
export const MAX_ITEMS = 8;
export const MAX_PHOTOS_PER_ITEM = 6;
export const MAX_PHOTOS = 30;
export const MAX_PHOTO_BYTES = 1.5 * 1024 * 1024; // browser compresses to ~400KB
const AGE_KEYS = ['under-1', '1-3', '3-5', '5-10', '10-plus', 'unknown'];
const SHOT_KEYS = ['whole', 'side', 'fabric', 'seat', 'surface', 'headboard', 'top', 'chair', 'joint', 'legs', 'inside', 'hardware', 'edge', 'damage', 'label', 'other'];

// The per-item details from the form: [{ typeKey, ageKey, paidRs, brand, details }].
// Returns null when the form sent none (older page), or an empty list is invalid.
export function parseItems(raw) {
  if (raw == null || raw === '') return null;
  let list;
  try { list = JSON.parse(String(raw)); } catch { return null; }
  if (!Array.isArray(list) || !list.length) return null;
  const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
  return list.slice(0, MAX_ITEMS).map(it => {
    const o = it && typeof it === 'object' ? it : {};
    const typeKey = /^[a-z0-9-]{2,20}$/.test(String(o.typeKey || '')) && BENCHMARKS[o.typeKey] ? o.typeKey : '';
    const ageKey = AGE_KEYS.includes(o.ageKey) ? o.ageKey : 'unknown';
    const paid = Math.round(Number(String(o.paidRs || '').replace(/[^\d.]/g, '')));
    return {
      typeKey,
      ageKey,
      paidRs: paid >= 1000 && paid <= 5000000 ? paid : null,
      brand: text(o.brand, 40),
      details: text(o.details, 200),
    };
  });
}

// FS-YYYYMMDD-XXXX, using an alphabet without look-alike characters.
export function makeId() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  const suffix = Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `FS-${ymd}-${suffix}`;
}

export function cleanName(raw) {
  const s = String(raw || '')
    .replace(/[\u0000-\u001f\u007f<>"'\\/]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return s.length >= 2 ? s : null;
}

// Same rules as normalizePhone() in index.html. The browser sends international
// numbers as bare digits (the "+" is dropped), so 11+ digits not starting with
// 92 are accepted as international here.
export function normalizePhone(raw) {
  const s = String(raw || '').trim();
  let d = s.replace(/\D/g, '');
  const intl = s.startsWith('+') || d.startsWith('00');
  if (d.startsWith('00')) d = d.slice(2);
  if (/^03\d{9}$/.test(d)) return '92' + d.slice(1);
  if (/^3\d{9}$/.test(d)) return '92' + d;
  if (/^923\d{9}$/.test(d)) return d;
  if (/^[1-9]\d{9,14}$/.test(d) && !d.startsWith('92') && (intl || d.length >= 11)) return d;
  return null;
}

// Photo guide results per photo (shot label and checks), from the form's "photo_meta" fields.
export function parsePhotoMetas(rawList) {
  return rawList.map(raw => {
    let m;
    try { m = JSON.parse(String(raw)); } catch { return null; }
    if (!m || typeof m !== 'object') return null;
    return {
      shot: SHOT_KEYS.includes(m.shot) ? m.shot : '',
      issue: String(m.issue || '').replace(/[^\p{L}\p{N} ?]/gu, '').slice(0, 30),
      blurry: m.blurry === true, dark: m.dark === true, small: m.small === true,
      tooFar: m.tooFar === true, damage: m.damage === true, material: m.material === true,
    };
  });
}

// Checks the photo list and the item assignment. Returns an error text, or
// null when fine. `photoItems` is the item number (1-based) of each photo.
export function checkPhotos(photos, items, photoItems) {
  if (!photos.length) return 'Please add at least one photo.';
  if (photos.length > MAX_PHOTOS) return `Please send at most ${MAX_PHOTOS} photos.`;
  for (const p of photos) {
    if (!String(p.type || '').startsWith('image/')) return 'Only image files can be uploaded.';
    if (p.size > MAX_PHOTO_BYTES) return 'One of the photos is too large.';
  }
  if (items) {
    if (photoItems.length !== photos.length) return 'Invalid form submission.';
    for (const n of photoItems) if (!Number.isInteger(n) || n < 1 || n > items.length) return 'Invalid form submission.';
    for (let n = 1; n <= items.length; n++) {
      const count = photoItems.filter(x => x === n).length;
      if (!count) return `Please add at least one photo for item ${n}.`;
      if (count > MAX_PHOTOS_PER_ITEM) return `Please send at most ${MAX_PHOTOS_PER_ITEM} photos per item.`;
    }
  }
  return null;
}

// Saves the submission in Google Drive and starts pricing it.
//   photos: File objects; photoItems: item number of each photo (ignored without items)
//   source: 'website' (customer form) or 'sales' (admin "+ New quote"); createdBy: admin email
// Returns { id, folderId }.
export async function saveSubmission(env, { name, phone, lang = 'en', items, photos, photoItems = [], metas = [], source = 'website', createdBy = '', waitUntil }) {
  const itemOf = items ? i => photoItems[i] : () => 1;
  const id = makeId();
  const createdAt = new Date().toISOString();
  const token = await getAccessToken(env);
  const rootId = await getRootFolderId(env, token);
  const folder = await driveCreate(token, {
    name: `${id} - ${name}`,
    mimeType: FOLDER_MIME,
    parents: [rootId],
    appProperties: { fsId: id, status: 'new', source },
  });

  const uploaded = [];
  const perItem = {};
  for (let i = 0; i < photos.length; i++) {
    const p = photos[i];
    const item = itemOf(i);
    perItem[item] = (perItem[item] || 0) + 1;
    const fileName = items ? `${id}-item${item}-photo-${perItem[item]}.jpg` : `${id}-photo-${i + 1}.jpg`;
    const file = await driveUpload(token, { name: fileName, parents: [folder.id] }, p.type || 'image/jpeg', await p.arrayBuffer());
    uploaded.push({ name: fileName, fileId: file.id, bytes: p.size, item, ...(metas.length === photos.length && metas[i] ? { guide: metas[i] } : {}) });
  }

  const submission = {
    id,
    createdAt,
    status: 'new',
    source: source === 'sales' ? 'sales' : 'website',
    ...(createdBy ? { createdBy } : {}),
    lang,
    customer: { name, whatsapp: phone },
    ...(items ? { items } : {}),
    photos: uploaded,
    driveFolderId: folder.id,
  };
  await driveUpload(
    token,
    { name: 'submission.json', parents: [folder.id] },
    'application/json',
    new TextEncoder().encode(JSON.stringify(submission, null, 2)),
  );

  // Create or update the customer record (CRM); never fails the save.
  await linkSubmission(env, { name, phone, source: submission.source, quoteId: id, folderId: folder.id, createdBy });

  // Email the owner in the background; never blocks or fails the save.
  if (typeof waitUntil === 'function') {
    waitUntil(sendUploadNotification(env, submission).catch(e => console.error('notify failed:', e)));
  }

  // Price in the background; the sender doesn't wait for it. With the pricing
  // queue, the pricer Worker handles it (with retries); without it, try within
  // this request's short background window.
  if (aiEnabled(env)) {
    if (env.PRICING_QUEUE) {
      await env.PRICING_QUEUE.send({ folderId: folder.id, from: 'upload' })
        .catch(e => console.error('queue send failed:', e)); // the cron sweep picks it up later
    } else if (typeof waitUntil === 'function') {
      waitUntil(priceSubmission(env, folder.id).catch(() => {}));
    }
  }

  return { id, folderId: folder.id };
}

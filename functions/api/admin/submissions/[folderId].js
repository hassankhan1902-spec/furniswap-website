// GET  /api/admin/submissions/:folderId   submission, AI quote and review
// POST /api/admin/submissions/:folderId   { action: "price" | "comparables" | "adjust" | "approve" | "sent" | "reopen" | "trash",
//                                          finalCredit?, note?, listings?, item?, fields? }
// Quotes are always returned as version 3 (items[] + total).
import { adminJson } from '../_middleware.js';
import {
  getAccessToken, getFolder, getRootFolderId, readJsonFile, writeJsonFile, setAppProperties, trashFile,
} from '../../../_lib/drive.js';
import { priceSubmission, recalcItem, submissionItems, summarizeQuote, upgradeQuote } from '../../../_lib/pricing.js';
import { SHOT_LABELS, shotsForType } from '../../../_lib/photocheck.js';
import { cleanListings } from '../../../_lib/market.js';
import { quoteUpdated } from '../../../_lib/crm.js';
import { BENCHMARKS, CONDITION_RATES, AGE_FACTORS, MATERIAL_FACTORS, OLX_PHRASES } from '../../../_lib/valuation.js';

async function loadFolder(env, folderId) {
  if (!/^[A-Za-z0-9_-]{10,}$/.test(folderId || '')) return null;
  const token = await getAccessToken(env);
  const folder = await getFolder(token, folderId).catch(() => null);
  if (!folder || folder.trashed) return null;
  const rootId = await getRootFolderId(env, token);
  if (!(folder.parents || []).includes(rootId)) return null;
  return { token, folder };
}

export async function onRequestGet({ env, params }) {
  const loaded = await loadFolder(env, params.folderId);
  if (!loaded) return adminJson(404, { ok: false, error: 'Submission not found.' });
  const { token, folder } = loaded;
  const [submission, quote, review] = await Promise.all([
    readJsonFile(token, folder.id, 'submission.json'),
    readJsonFile(token, folder.id, 'quote.json'),
    readJsonFile(token, folder.id, 'review.json'),
  ]);
  // Photo guide coverage per item: which needed shots arrived and which are missing.
  const guide = {};
  if (submission && (submission.photos || []).some(p => p.guide)) {
    for (const it of submissionItems(submission)) {
      const list = shotsForType(it.typeKey).filter(s => s !== 'label');
      const have = new Set(it.photos.filter(p => p.guide && !p.guide.issue).flatMap(p => [p.guide.shot, p.guide.damage ? 'damage' : null]).filter(Boolean));
      guide[it.n] = { have: list.filter(s => have.has(s)), missing: list.filter(s => !have.has(s) && s !== 'damage') };
    }
  }
  return adminJson(200, {
    ok: true,
    folderId: folder.id,
    status: (folder.appProperties || {}).status || 'new',
    error: (folder.appProperties || {}).error || null,
    submission,
    quote: upgradeQuote(quote),
    review,
    guide,
    labels: {
      types: Object.fromEntries(Object.entries(BENCHMARKS).map(([k, v]) => [k, v.name])),
      conditions: Object.fromEntries(Object.entries(CONDITION_RATES).map(([k, v]) => [k, v.label])),
      ages: Object.keys(AGE_FACTORS),
      materials: Object.keys(MATERIAL_FACTORS),
      shots: SHOT_LABELS,
      olxPhrases: OLX_PHRASES,
    },
  });
}

export async function onRequestPost({ request, env, params, data }) {
  const loaded = await loadFolder(env, params.folderId);
  if (!loaded) return adminJson(404, { ok: false, error: 'Submission not found.' });
  const { token, folder } = loaded;

  let body;
  try {
    body = await request.json();
  } catch {
    return adminJson(400, { ok: false, error: 'Invalid request.' });
  }

  const action = body && body.action;

  // Spam or test uploads: move the whole folder to the Drive trash (Google
  // keeps it there for 30 days). Approved or sent quotes are kept.
  if (action === 'trash') {
    const status = (folder.appProperties || {}).status;
    if (['approved', 'sent'].includes(status)) {
      return adminJson(409, { ok: false, error: 'Approved or sent quotes can\'t be deleted here.' });
    }
    await trashFile(token, folder.id);
    console.log(JSON.stringify({ trashed: folder.id, name: folder.name, by: data.adminEmail }));
    return adminJson(200, { ok: true });
  }

  const review = (await readJsonFile(token, folder.id, 'review.json')) || { history: [] };
  const stamp = { by: data.adminEmail, at: new Date().toISOString() };

  if (action === 'price') {
    try {
      const quote = await priceSubmission(env, folder.id, { force: body.force === true });
      return adminJson(200, { ok: true, quote });
    } catch (err) {
      const code = err.code || 'internal';
      const status = code === 'busy' || code === 'already_approved' ? 409 : code === 'ai:not_configured' ? 503 : code === 'ai:quota' ? 429 : 502;
      return adminJson(status, { ok: false, error: err.message, code });
    }
  }

  // Changes to one item of an existing quote, without calling the AI again:
  //   "comparables": OLX listings a team member picked by hand (sets the cap);
  //   "adjust": team corrections to type / condition / age / material.
  if (action === 'comparables' || action === 'adjust') {
    const status = (folder.appProperties || {}).status;
    if (['approved', 'sent'].includes(status)) {
      return adminJson(409, { ok: false, error: 'This quote is already approved. Reopen it first.' });
    }
    if (status === 'pricing') return adminJson(409, { ok: false, error: 'The AI is still pricing this one. Try again shortly.' });
    const quote = upgradeQuote(await readJsonFile(token, folder.id, 'quote.json'));
    if (!quote || !quote.items) return adminJson(409, { ok: false, error: 'Run the AI on this submission first.' });
    const item = quote.items.find(it => it.n === (Number(body.item) || 1));
    if (!item) return adminJson(400, { ok: false, error: 'Unknown item.' });

    if (action === 'comparables') {
      const picked = (Array.isArray(body.listings) ? body.listings : []).slice(0, 20)
        .map(l => ({ ...l, similarity: 'high' }));
      const comparables = cleanListings(picked, true, 20);
      if (!comparables.length) return adminJson(400, { ok: false, error: 'No valid OLX listings were received.' });
      Object.assign(item, { comparables, comparablesSource: 'team', comparablesBy: stamp.by, comparablesAt: stamp.at });
    } else {
      const allowed = {
        typeKey: Object.keys(BENCHMARKS),
        conditionKey: Object.keys(CONDITION_RATES),
        ageKey: Object.keys(AGE_FACTORS),
        materialKey: Object.keys(MATERIAL_FACTORS),
      };
      const fields = {};
      for (const [k, list] of Object.entries(allowed)) {
        const v = body.fields && body.fields[k];
        if (v == null || v === '') continue; // empty = back to the AI / customer value
        if (!list.includes(v)) return adminJson(400, { ok: false, error: `Invalid ${k}.` });
        fields[k] = v;
      }
      item.corrections = Object.keys(fields).length ? { fields, by: stamp.by, at: stamp.at } : undefined;
    }
    await recalcItem(env, item);
    const props = summarizeQuote(quote);
    await writeJsonFile(token, folder.id, 'quote.json', quote);
    await setAppProperties(token, folder.id, { status: 'priced', error: '', ...props });
    return adminJson(200, { ok: true, quote });
  }

  if (action === 'approve') {
    const finalCredit = Math.round(Number(body.finalCredit));
    if (!Number.isFinite(finalCredit) || finalCredit < 0 || finalCredit > 5_000_000) {
      return adminJson(400, { ok: false, error: 'Enter a valid credit amount.' });
    }
    const note = String(body.note || '').slice(0, 1000);
    Object.assign(review, { finalCredit, note, approvedBy: stamp.by, approvedAt: stamp.at, sentAt: null });
    review.history.push({ action: 'approve', finalCredit, ...stamp });
    await writeJsonFile(token, folder.id, 'review.json', review);
    await setAppProperties(token, folder.id, { status: 'approved', finalCredit: String(finalCredit) });
    await quoteUpdated(env, folder.id, { status: 'approved', credit: finalCredit, by: stamp.by });
    return adminJson(200, { ok: true, review });
  }

  if (action === 'sent') {
    review.sentAt = stamp.at;
    review.sentBy = stamp.by;
    review.history.push({ action: 'sent', ...stamp });
    await writeJsonFile(token, folder.id, 'review.json', review);
    await setAppProperties(token, folder.id, { status: 'sent' });
    await quoteUpdated(env, folder.id, { status: 'sent', by: stamp.by });
    return adminJson(200, { ok: true, review });
  }

  if (action === 'reopen') {
    review.history.push({ action: 'reopen', ...stamp });
    await writeJsonFile(token, folder.id, 'review.json', review);
    const props = folder.appProperties || {};
    await setAppProperties(token, folder.id, { status: props.minCredit ? 'priced' : 'new' });
    await quoteUpdated(env, folder.id, { status: 'reopened', by: stamp.by });
    return adminJson(200, { ok: true, review });
  }

  return adminJson(400, { ok: false, error: 'Unknown action.' });
}

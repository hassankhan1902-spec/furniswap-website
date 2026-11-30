// AI pricing for one submission, entirely on Cloudflare (free tier):
//   1. Each item the customer added is assessed separately: a Workers AI
//      vision model judges condition and material from that item's photos.
//      What the customer told us (type, age, price paid) is taken as fact;
//      a different type in the photos is flagged, not overridden.
//   2. Credit per item. When there is an OLX market price for the item's type
//      (OLX listings the team picked for this quote, 3+, else the price
//      library, library.js, 5+): credit = 85% of the OLX median × condition
//      adjustment (valuation.js priceFromMarket). Otherwise the catalogue
//      formula (calculateCredit) is used and the item is flagged.
//      Team corrections (type/condition/age/material) win over everything.
//   3. quote.json (version 3, items[] + total) is written to the submission's
//      Drive folder and the folder's status moves to "priced" (or "failed").
//
// Needs the Workers AI binding named AI (Pages → Settings → Bindings).
// Optional env vars: AI_MODEL (default DEFAULT_MODEL below), OLX_SHARE_PCT (default 85).
//
// The previous Claude Haiku version is parked in functions/_legacy/anthropic/.

import {
  BENCHMARKS, CONDITION_RATES, AGE_FACTORS, MATERIAL_FACTORS, DEFAULT_AGE_KEY,
  DEFAULT_OLX_SHARE_PCT, calculateCredit, priceFromMarket, olxQueryFor,
} from './valuation.js';
import {
  getAccessToken, getFolder, readJsonFile, downloadFile, writeJsonFile, setAppProperties,
} from './drive.js';
import { libraryMarket } from './library.js';
import { SHOT_LABELS } from './photocheck.js';

// Thinking off: ~15 neurons per quote instead of 50–110, so ~50–60 quotes a day
// stay well inside the free 10,000 neurons/day. Set AI_MODEL to the plain id
// (without "#nothink") to turn thinking back on.
export const DEFAULT_MODEL = '@cf/google/gemma-4-26b-a4b-it#nothink';

// Models compared by the admin benchmark. A "#nothink" suffix turns the model's
// reasoning step off (only for models that have one).
export const BENCHMARK_MODELS = [
  '@cf/google/gemma-4-26b-a4b-it',
  '@cf/google/gemma-4-26b-a4b-it#nothink',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/qwen/qwen3.8-27b',
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
  '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
];

// Workers AI bills in Neurons: $0.011 per 1,000, with 10,000 free per day.
export const USD_PER_NEURON = 0.011 / 1000;
export const FREE_NEURONS_PER_DAY = 10000;

const MAX_PHOTOS_TO_SEND = 4;
// A run older than this is treated as abandoned (e.g. the background task was cut off).
export const STALE_PRICING_MS = 3 * 60 * 1000;

const TYPE_KEYS = Object.keys(BENCHMARKS);
const CONDITION_KEYS = Object.keys(CONDITION_RATES);
const AGE_KEYS = [...Object.keys(AGE_FACTORS), 'unknown'];
const MATERIAL_KEYS = Object.keys(MATERIAL_FACTORS);
const CONFIDENCE = ['high', 'medium', 'low'];

const ASSESSMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'itemDescription', 'typeKey', 'typeConfidence', 'materialKey', 'materialConfidence',
    'conditionKey', 'conditionConfidence', 'conditionNotes', 'ageKey', 'photoIssues', 'searchQuery',
  ],
  properties: {
    itemDescription: { type: 'string', description: 'One sentence: what the item is, size, colour, style, visible brand.' },
    typeKey: { type: 'string', enum: TYPE_KEYS },
    typeConfidence: { type: 'string', enum: CONFIDENCE },
    materialKey: { type: 'string', enum: MATERIAL_KEYS },
    materialConfidence: { type: 'string', enum: CONFIDENCE },
    conditionKey: { type: 'string', enum: CONDITION_KEYS },
    conditionConfidence: { type: 'string', enum: CONFIDENCE },
    conditionNotes: { type: 'string', description: 'Visible wear, damage or repairs, or "none visible".' },
    ageKey: { type: 'string', enum: AGE_KEYS, description: 'Use "unknown" unless the photos give real evidence of age.' },
    photoIssues: { type: 'string', description: 'Problems that limit the assessment (blurry, item cut off, several items), or "" if none.' },
    searchQuery: { type: 'string', description: 'A short shape or style detail only, e.g. "glass top", "L shape", "corner", "recliner", "round", "sofa cum bed", or "" if none. Never colour, brand, condition or size words.' },
  },
};

const SYSTEM_PROMPT = `You assess used furniture for FurniSwap, a furniture trade-in business in Islamabad and Rawalpindi, Pakistan. A customer has sent photos of furniture they want to trade in. Your answer feeds a fixed pricing formula, and a FurniSwap team member reviews every quote before the customer sees it.

Look carefully at all photos. Decide which category best fits the main item, what it is mostly made of, and its condition. Judge condition strictly from what is visible: scratches, stains, torn or faded fabric, sagging cushions, loose joints, peeling veneer. If an important part isn't visible, lower your confidence instead of guessing.

Allowed values:
- typeKey: ${TYPE_KEYS.map(k => `${k} (${BENCHMARKS[k].name})`).join(', ')}
- materialKey: ${MATERIAL_KEYS.join(', ')}
- conditionKey: ${CONDITION_KEYS.map(k => `${k} (${CONDITION_RATES[k].label})`).join(', ')}
- ageKey: ${AGE_KEYS.join(', ')} (years; use "unknown" unless the photos show real evidence of age)
- confidences: high, medium, low

Material guide: sheesham, acacia and teak/oak are solid woods; "hardwood" is other solid wood; "mdf-chipboard" covers MDF, particle board and laminate; "mixed-other" covers metal, glass, cane, plastic or unclear mixes. Solid wood and veneer can look alike in photos, so say "low" confidence unless grain, edges or joints make it clear.

Category guide: a set counts by total seats (3+2 is sofa-5, 3+2+1+1 is sofa-7). Use "other" only when nothing else fits.

Reply with one JSON object only, with exactly these keys: ${ASSESSMENT_SCHEMA.required.join(', ')}.`;

export function aiEnabled(env) {
  return !!(env && env.AI && typeof env.AI.run === 'function');
}

export function currentModel(env) {
  return String((env && env.AI_MODEL) || DEFAULT_MODEL).trim();
}

// Downloads up to `max` photos of a submission as data URLs.
export async function loadPhotos(token, submission, max = MAX_PHOTOS_TO_SEND) {
  const images = [];
  for (const p of (submission.photos || []).slice(0, max)) {
    const res = await downloadFile(token, p.fileId);
    const bytes = new Uint8Array(await res.arrayBuffer());
    images.push(`data:${normalizeImageType(res.headers.get('content-type'))};base64,${toBase64(bytes)}`);
  }
  return images;
}

// Runs one model on the photos. Returns { assessment, usage }.
// modelSpec is a Workers AI model id, optionally with "#nothink".
export async function assessPhotos(env, images, modelSpec, hint = '') {
  if (!aiEnabled(env)) throw codedError('Workers AI binding "AI" is not configured', 'ai:not_configured');
  if (!images.length) throw codedError('No photos to assess', 'no_photos');
  const [model, variant] = String(modelSpec).split('#');
  const started = Date.now();

  const run = imgs => {
    const inputs = {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            ...imgs.map(url => ({ type: 'image_url', image_url: { url } })),
            { type: 'text', text: `These ${imgs.length} photo(s) show one item of a customer's furniture. ${hint ? hint + ' ' : ''}Assess the item and reply with the JSON object.` },
          ],
        },
      ],
      response_format: { type: 'json_schema', json_schema: { name: 'assessment', schema: ASSESSMENT_SCHEMA, strict: true } },
      max_tokens: 4000,
      temperature: 0.2,
    };
    if (variant === 'nothink') inputs.chat_template_kwargs = { enable_thinking: false };
    return env.AI.run(model, inputs);
  };

  let imagesSent = images.length;
  let result;
  try {
    result = await run(images);
  } catch (err) {
    // Some models accept only one image per request; retry with the first photo.
    if (images.length < 2) throw wrapAiError(err);
    imagesSent = 1;
    try { result = await run(images.slice(0, 1)); } catch (err2) { throw wrapAiError(err2); }
  }

  const u = (result && result.usage) || {};
  const neurons = Number(u.neurons) || 0;
  const usage = {
    model: modelSpec,
    imagesSent,
    inputTokens: u.prompt_tokens || 0,
    outputTokens: u.completion_tokens || 0,
    neurons: Math.round(neurons * 10) / 10,
    costUsd: Math.round(neurons * USD_PER_NEURON * 1e6) / 1e6,
    ms: Date.now() - started,
  };

  const assessment = normalizeAssessment(parseModelJson(result));
  return { assessment, usage };
}

// Turns an assessment into the credit range and review flags.
// comparables: OLX listings; null means there is no market data.
// source: 'team' (picked by hand with the extension) or 'search'.
// stated: what the customer told us { typeKey, ageKey, paidRs } (taken as fact).
// corrections: what the team changed { typeKey, conditionKey, ageKey, materialKey } (wins over all).
export function quoteFromAssessment(env, a, comparables = null, source = 'team', { stated = {}, corrections = {} } = {}) {
  const typeKey = corrections.typeKey || stated.typeKey || a.typeKey;
  const conditionKey = corrections.conditionKey || a.conditionKey;
  const materialKey = corrections.materialKey || a.materialKey;
  const ageSource = corrections.ageKey ? 'team' : stated.ageKey && stated.ageKey !== 'unknown' ? 'customer' : a.ageKey !== 'unknown' ? 'ai' : 'assumed';
  const ageKey = corrections.ageKey || (ageSource === 'customer' ? stated.ageKey : ageSource === 'ai' ? a.ageKey : DEFAULT_AGE_KEY);
  const sharePct = Number(env.OLX_SHARE_PCT) > 0 ? Number(env.OLX_SHARE_PCT) : DEFAULT_OLX_SHARE_PCT;
  const credit = priceFromMarket(
    calculateCredit(typeKey, conditionKey, ageKey, materialKey, { paidRs: stated.paidRs }),
    comparables || [], { sharePct, conditionKey });
  const flags = [];
  if (credit.basis === 'olx') {
    flags.push(source === 'search' ? 'market_data_from_search' : source === 'library' ? 'market_data_from_library' : 'market_data_from_team');
  } else {
    flags.push('catalogue_estimate');
  }
  const typeStated = Boolean(corrections.typeKey || stated.typeKey);
  if (stated.typeKey && !corrections.typeKey && a.typeKey !== stated.typeKey) flags.push('type_mismatch');
  if ((!typeStated && a.typeConfidence === 'low') || (!corrections.conditionKey && a.conditionConfidence === 'low')) flags.push('needs_human_look');
  if (!corrections.materialKey && a.materialConfidence === 'low') flags.push('material_uncertain');
  if (ageSource === 'assumed') flags.push('age_assumed');
  if (credit.paid && !credit.paid.used) flags.push('paid_price_unusual');
  if (a.photoIssues) flags.push('photo_issues');
  if (Object.keys(corrections).some(k => corrections[k])) flags.push('corrected_by_team');
  return { typeKey, conditionKey, materialKey, ageKey, ageSource, credit, flags };
}

// Sums item credits into the quote total.
export function totalOf(items) {
  return {
    minCredit: items.reduce((s, it) => s + (it.credit ? it.credit.minCredit : 0), 0),
    maxCredit: items.reduce((s, it) => s + (it.credit ? it.credit.maxCredit : 0), 0),
  };
}

// Items of a submission. Uploads before per-item quotes are one item holding
// all photos.
export function submissionItems(submission) {
  const photos = submission.photos || [];
  if (Array.isArray(submission.items) && submission.items.length) {
    return submission.items.map((it, i) => ({ ...it, n: i + 1, photos: photos.filter(p => p.item === i + 1) }));
  }
  return [{ n: 1, photos }];
}

function hintFor(item) {
  const parts = [];
  if (item.typeKey && BENCHMARKS[item.typeKey]) parts.push(`The customer says it is: ${BENCHMARKS[item.typeKey].name}.`);
  if (item.details) parts.push(`Customer's note: "${String(item.details).slice(0, 120)}".`);
  if (item.brand) parts.push(`Brand: ${String(item.brand).slice(0, 40)}.`);
  if (parts.length) parts.push('Still choose typeKey from what the photos show, so we can spot mismatches.');
  // What each photo shows, from the photo guide on the upload form.
  const shots = item.photos.map((p, i) => (p.guide && SHOT_LABELS[p.guide.shot] ? `photo ${i + 1} = ${SHOT_LABELS[p.guide.shot].toLowerCase()}${p.guide.damage ? ' (shows damage)' : ''}` : null));
  if (shots.some(Boolean)) parts.push(`Photo guide: ${shots.filter(Boolean).join('; ')}. Use the close-ups to judge material and condition.`);
  return parts.join(' ');
}

// Best photos for the AI first: sharp ones, then the most telling shots.
const SHOT_PRIORITY = ['whole', 'damage', 'fabric', 'surface', 'top', 'seat', 'edge', 'joint', 'headboard', 'chair', 'side', 'inside', 'hardware', 'legs', 'label'];
function bestPhotos(photos, n) {
  const score = p => {
    const g = p.guide;
    if (!g) return 50;
    const bad = g.blurry || g.dark || g.tooFar || g.issue ? 100 : 0;
    const rank = SHOT_PRIORITY.indexOf(g.shot);
    return bad + (rank === -1 ? 40 : rank);
  };
  // Stable: keep upload order among equals; one photo per shot before repeats.
  const seen = new Set();
  const sorted = photos.map((p, i) => ({ p, i, s: score(p) })).sort((a, b) => a.s - b.s || a.i - b.i);
  const first = sorted.filter(x => { const k = x.p.guide && x.p.guide.shot; if (!k || seen.has(k)) return false; seen.add(k); return true; });
  const rest = sorted.filter(x => !first.includes(x));
  return [...first, ...rest].slice(0, n).map(x => x.p);
}

// Market data for one item, best first: OLX listings the team picked for this
// quote, else the price library's listings for the item's type, else none.
// Returns { comparables, source, market } or { comparables: null }.
async function marketFor(env, item, typeKey) {
  if (item.comparablesSource === 'team' && (item.comparables || []).length) {
    return { comparables: item.comparables, source: 'team', market: null };
  }
  try {
    const lib = await libraryMarket(env, typeKey);
    if (lib) {
      return {
        comparables: lib.comparables,
        source: 'library',
        market: { source: 'library', median: lib.median, count: lib.count, scope: lib.scope, at: new Date().toISOString() },
      };
    }
  } catch (err) {
    console.error('price library lookup failed:', err && err.message);
  }
  return { comparables: null, source: 'team', market: null };
}

// Prices one item (from scratch). `previous` is the same item in the last
// quote: team-picked OLX listings and team corrections carry over.
async function priceItem(env, token, item, model, previous) {
  const images = await loadPhotos(token, { photos: item.photos });
  const { assessment: a, usage } = await assessPhotos(env, images, model, hintFor(item));
  const keep = previous && previous.comparablesSource === 'team' && (previous.comparables || []).length ? previous : null;
  const corrections = (previous && previous.corrections && previous.corrections.fields) || {};
  const stated = { typeKey: item.typeKey || '', ageKey: item.ageKey || '', paidRs: item.paidRs || null };
  const m = await marketFor(env, keep || {}, corrections.typeKey || stated.typeKey || a.typeKey);
  const result = quoteFromAssessment(env, a, m.comparables, m.source, { stated, corrections });
  return {
    market: m.market,
    n: item.n,
    stated: { ...stated, brand: item.brand || '', details: item.details || '' },
    photoFileIds: item.photos.map(p => p.fileId),
    assessment: a,
    typeKeyUsed: result.typeKey,
    olxQuery: olxQueryFor(result.typeKey, a.searchQuery),
    conditionKeyUsed: result.conditionKey,
    materialKeyUsed: result.materialKey,
    ageKeyUsed: result.ageKey,
    ageSource: result.ageSource,
    comparables: keep ? keep.comparables : [],
    ...(keep ? { comparablesSource: 'team', comparablesBy: keep.comparablesBy, comparablesAt: keep.comparablesAt } : {}),
    ...(previous && previous.corrections ? { corrections: previous.corrections } : {}),
    credit: result.credit,
    flags: result.flags,
    usage,
  };
}

// Re-computes one already-assessed item (no AI call), e.g. after a team
// correction or new OLX listings. Mutates and returns the item.
export async function recalcItem(env, item) {
  const stated = item.stated || {};
  const corrections = (item.corrections && item.corrections.fields) || {};
  const m = await marketFor(env, item, corrections.typeKey || stated.typeKey || item.assessment.typeKey);
  const result = quoteFromAssessment(env, item.assessment, m.comparables, m.source, { stated, corrections });
  Object.assign(item, {
    market: m.market,
    typeKeyUsed: result.typeKey,
    // A type correction changes the search too; the AI's shape hint only fits its own type.
    olxQuery: olxQueryFor(result.typeKey, result.typeKey === item.assessment.typeKey ? item.assessment.searchQuery : ''),
    conditionKeyUsed: result.conditionKey,
    materialKeyUsed: result.materialKey,
    ageKeyUsed: result.ageKey,
    ageSource: result.ageSource,
    credit: result.credit,
    flags: result.flags,
  });
  return item;
}

// Quote-level summary fields from the items (and the folder properties the
// admin list shows).
export function summarizeQuote(quote) {
  const total = totalOf(quote.items);
  quote.credit = total;
  quote.flags = [...new Set(quote.items.flatMap(it => it.flags))];
  const types = quote.items.map(it => it.typeKeyUsed);
  return {
    minCredit: String(total.minCredit),
    maxCredit: String(total.maxCredit),
    typeKey: (types[0] + (types.length > 1 ? ` +${types.length - 1}` : '')).slice(0, 60),
    items: String(quote.items.length),
    flags: quote.flags.join(',').slice(0, 100),
  };
}

// Older quotes (version 2) as a one-item version 3 quote.
export function upgradeQuote(quote) {
  if (!quote || quote.version >= 3 || !quote.assessment) return quote;
  const a = quote.assessment;
  return {
    ...quote,
    version: 3,
    items: [{
      n: 1,
      stated: {},
      assessment: a,
      typeKeyUsed: a.typeKey,
      conditionKeyUsed: a.conditionKey,
      materialKeyUsed: a.materialKey,
      ageKeyUsed: a.ageKeyUsed || (a.ageKey === 'unknown' ? DEFAULT_AGE_KEY : a.ageKey),
      ageSource: a.ageKey === 'unknown' ? 'assumed' : 'ai',
      comparables: quote.comparables || [],
      ...(quote.comparablesSource ? { comparablesSource: quote.comparablesSource, comparablesBy: quote.comparablesBy, comparablesAt: quote.comparablesAt } : {}),
      credit: quote.credit,
      flags: quote.flags || [],
      usage: quote.usage,
    }],
  };
}

// Prices one submission folder. Returns the quote object that was saved.
export async function priceSubmission(env, folderId, { force = false } = {}) {
  if (!aiEnabled(env)) throw codedError('Workers AI binding "AI" is not configured', 'ai:not_configured');
  const token = await getAccessToken(env);
  const folder = await getFolder(token, folderId);
  const props = folder.appProperties || {};

  if (!force && props.status === 'pricing' && Date.now() - Number(props.pricingStartedAt || 0) < STALE_PRICING_MS) {
    throw codedError('Pricing is already running for this submission', 'busy');
  }
  if (!force && ['approved', 'sent'].includes(props.status)) {
    throw codedError('Submission is already approved', 'already_approved');
  }

  await setAppProperties(token, folderId, { status: 'pricing', pricingStartedAt: String(Date.now()) });

  try {
    const submission = await readJsonFile(token, folderId, 'submission.json');
    if (!submission) throw codedError('submission.json missing', 'no_submission');

    const model = currentModel(env);
    const previous = upgradeQuote(await readJsonFile(token, folderId, 'quote.json'));
    const items = [];
    const all = submissionItems(submission).filter(it => it.photos.length);
    // Free plan: at most 50 outside requests per run, so with many items each
    // sends fewer photos to the AI (each photo download is one request).
    const photosEach = Math.max(1, Math.min(MAX_PHOTOS_TO_SEND, Math.floor(28 / Math.max(all.length, 1))));
    for (const item of all) {
      const prev = previous && previous.items ? previous.items.find(p => p.n === item.n) : null;
      items.push(await priceItem(env, token, { ...item, photos: bestPhotos(item.photos, photosEach) }, model, prev));
    }
    if (!items.length) throw codedError('No photos to assess', 'no_photos');

    const quote = {
      version: 3,
      submissionId: submission.id,
      pricedAt: new Date().toISOString(),
      model,
      items,
      usage: {
        neurons: Math.round(items.reduce((s, it) => s + (it.usage.neurons || 0), 0) * 10) / 10,
        ms: items.reduce((s, it) => s + (it.usage.ms || 0), 0),
      },
    };
    const props = summarizeQuote(quote);
    await writeJsonFile(token, folderId, 'quote.json', quote);
    await setAppProperties(token, folderId, { status: 'priced', pricingStartedAt: '', error: '', ...props });
    return quote;
  } catch (err) {
    console.error('priceSubmission failed:', err && err.stack ? err.stack : err);
    await setAppProperties(token, folderId, {
      status: 'failed',
      pricingStartedAt: '',
      error: String(err.code || err.name || 'error').slice(0, 90),
    }).catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------- helpers

// Workers AI returns either OpenAI-style choices or { response }, and the
// answer may be an object, a JSON string, or JSON wrapped in a code fence.
export function parseModelJson(result) {
  const choice = result && Array.isArray(result.choices) ? result.choices[0] : null;
  let out = result && result.response != null ? result.response : choice && choice.message && choice.message.content;
  if (out && typeof out === 'object') return out;
  if (typeof out !== 'string' || !out.trim()) {
    const reason = choice && choice.finish_reason === 'length' ? 'ai:max_tokens' : 'ai:empty';
    throw codedError('The model returned no answer', reason);
  }
  out = out.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(out);
  } catch {
    const m = out.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]); } catch { /* fall through */ } }
    throw codedError('The model did not return valid JSON', 'ai:bad_json');
  }
}

// Checks the model's picks against the allowed values. Small slips (case,
// spaces) are fixed; anything outside the lists fails the run.
function normalizeAssessment(raw) {
  const pick = (v, allowed, field, fallback) => {
    const s = String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, '-');
    if (allowed.includes(s)) return s;
    if (fallback !== undefined) return fallback;
    throw codedError(`The model gave an invalid ${field}: ${String(v).slice(0, 40)}`, `ai:bad_${field}`);
  };
  const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
  return {
    itemDescription: text(raw.itemDescription, 300),
    typeKey: pick(raw.typeKey, TYPE_KEYS, 'type'),
    typeConfidence: pick(raw.typeConfidence, CONFIDENCE, 'confidence', 'low'),
    materialKey: pick(raw.materialKey, MATERIAL_KEYS, 'material', 'mixed-other'),
    materialConfidence: pick(raw.materialConfidence, CONFIDENCE, 'confidence', 'low'),
    conditionKey: pick(raw.conditionKey, CONDITION_KEYS, 'condition'),
    conditionConfidence: pick(raw.conditionConfidence, CONFIDENCE, 'confidence', 'low'),
    conditionNotes: text(raw.conditionNotes, 300),
    ageKey: pick(raw.ageKey, AGE_KEYS, 'age', 'unknown'),
    // Models sometimes write "None" instead of leaving it empty.
    photoIssues: /^(none|no|nil|n\/a|na|-|nothing|no issues?)\.?$/i.test(text(raw.photoIssues, 200)) ? '' : text(raw.photoIssues, 200),
    searchQuery: text(raw.searchQuery, 80),
  };
}

function wrapAiError(err) {
  const msg = String((err && err.message) || err || 'Workers AI error');
  let code = 'ai:error';
  if (/daily free allocation|neurons|4006|upgrade/i.test(msg)) code = 'ai:quota';
  else if (/not found|no such model|5007/i.test(msg)) code = 'ai:no_model';
  else if (/rate limit|429|3040/i.test(msg)) code = 'ai:rate_limited';
  return codedError(msg.slice(0, 200), code);
}

function codedError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function normalizeImageType(contentType) {
  const t = String(contentType || '').split(';')[0].trim().toLowerCase();
  return ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(t) ? t : 'image/jpeg';
}

function toBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

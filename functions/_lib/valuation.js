// Trade-in credit calculator shared by the AI pricing step and the admin page.
// The numbers mirror ValuationEngine in index.html (the public calculator):
// keep both in sync when benchmarks or factors change.

// base = typical price of the item new, in Rs. Entries marked "est." were added
// for per-item quotes and are first estimates: re-tune them from approved
// quotes and the OLX price library.
export const BENCHMARKS = {
  'sofa-1': { name: 'Single Armchair / Accent Chair', base: 32000 },
  'sofa-2': { name: '2-Seater Sofa', base: 42000 },          // est.
  'sofa-3': { name: '3-Seater Sofa', base: 60000 },          // est.
  'sofa-5': { name: '5-Seater Sofa Suite (3+2)', base: 95000 },
  'sofa-7': { name: '7-Seater Sofa Suite (3+2+1+1)', base: 135000 },
  'sofa-l': { name: 'L-Shape Corner Sectional', base: 155000 },
  'table-center': { name: 'Center / Coffee Table (Solid Wood)', base: 26000 },
  'table-side': { name: 'Side Table / Bedside Table', base: 10000 },   // est.
  'table-study': { name: 'Study / Office Desk', base: 24000 },          // est.
  'chair-office': { name: 'Office Chair', base: 16000 },                // est.
  'bed-single': { name: 'Single Bed Frame', base: 32000 },              // est.
  'bed-queen': { name: 'Queen Size Bed Frame', base: 62000 },
  'bed-king': { name: 'King Size Bed Frame', base: 75000 },
  'bed-suite': { name: 'Master Bed + 2 Side Tables + Dresser', base: 145000 },
  'dresser': { name: 'Dressing Table with Mirror', base: 30000 },      // est.
  'dining-4': { name: '4-Seater Dining Set (Table + 4 Chairs)', base: 58000 },
  'dining-6': { name: '6-Seater Dining Set (Table + 6 Chairs)', base: 90000 },
  'dining-8': { name: '8-Seater Dining Suite (Table + 8 Chairs)', base: 150000 },
  'storage-2': { name: '2-Door Wardrobe / Cupboard', base: 45000 },
  'storage-3': { name: '3-Door Wardrobe with Mirrors', base: 75000 },
  'storage-4': { name: '4-Door Master Wardrobe Unit', base: 110000 },
  'shelf': { name: 'Bookshelf / Display Cabinet', base: 22000 },       // est.
  'credenza': { name: 'Console / TV Credenza Unit', base: 48000 },
  'other': { name: 'Other Custom Furniture Piece', base: 50000 },
};

export const CONDITION_RATES = {
  'like-new': { min: 0.42, max: 0.52, label: 'Like New' },
  'good': { min: 0.30, max: 0.40, label: 'Good' },
  'fair': { min: 0.18, max: 0.28, label: 'Fair' },
  'poor': { min: 0.08, max: 0.16, label: 'Heavily Worn' },
};

export const AGE_FACTORS = {
  'under-1': 1.05,
  '1-3': 1.0,
  '3-5': 0.88,
  '5-10': 0.72,
  '10-plus': 0.58,
};

export const MATERIAL_FACTORS = {
  'sheesham': 1.15,
  'acacia': 1.10,
  'teak-oak': 1.18,
  'hardwood': 1.0,
  'mdf-chipboard': 0.85,
  'mixed-other': 0.95,
};

// Plain OLX search phrase per type: furniture type and size only, never
// colour, so searches find enough listings. Used by quotes and the price
// library's weekly checklist.
export const OLX_PHRASES = {
  'sofa-1': 'sofa chair',
  'sofa-2': '2 seater sofa',
  'sofa-3': '3 seater sofa',
  'sofa-5': '5 seater sofa set',
  'sofa-7': '7 seater sofa set',
  'sofa-l': 'L shape sofa',
  'table-center': 'center table',
  'table-side': 'side table',
  'table-study': 'study table',
  'chair-office': 'office chair',
  'bed-single': 'single bed',
  'bed-queen': 'queen size bed',
  'bed-king': 'king size bed',
  'bed-suite': 'bed set',
  'dresser': 'dressing table',
  'dining-4': '4 seater dining table',
  'dining-6': '6 seater dining table',
  'dining-8': '8 seater dining table',
  'storage-2': '2 door wardrobe',
  'storage-3': '3 door wardrobe',
  'storage-4': '4 door wardrobe',
  'shelf': 'bookshelf',
  'credenza': 'tv console',
  'other': 'furniture',
};

// The only shape/style words allowed into an OLX search. Anything else the AI
// writes (colours, "cushions", condition, filler) is ignored. Longer phrases
// first so "faux leather" wins over "leather".
const OLX_SHAPE_WORDS = [
  'sofa cum bed', 'faux leather', 'solid wood', 'glass top', 'marble top', 'wooden top', 'l shape',
  'corner', 'round', 'oval', 'square', 'rectangular', 'extendable', 'folding', 'recliner', 'sliding',
  'storage', 'mirror', 'leather', 'velvet', 'wooden', 'wood', 'sheesham', 'metal', 'iron', 'steel',
  'cane', 'rattan', 'tufted', 'chesterfield', 'poshish', 'hydraulic', 'ottoman', 'bunk', 'divan',
];
const MAX_SHAPE_WORDS = 2;

// OLX search phrase for an item: up to two allowed shape/style words found in
// the AI's hint (e.g. "glass top", "L shape", "recliner") + the type's plain phrase.
export function olxQueryFor(typeKey, shapeHint = '') {
  const base = OLX_PHRASES[typeKey] || OLX_PHRASES.other;
  const baseLower = ` ${base.toLowerCase()} `;
  let text = ` ${String(shapeHint || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const found = [];
  for (const phrase of OLX_SHAPE_WORDS) {
    const at = text.indexOf(` ${phrase} `);
    if (at === -1) continue;
    text = text.slice(0, at) + ' '.repeat(phrase.length + 1) + text.slice(at + phrase.length + 1); // don't match "leather" again inside "faux leather"
    if (!baseLower.includes(` ${phrase} `)) found.push({ phrase, at });
  }
  // "Sofa cum bed" is an item of its own: it replaces a sofa's base phrase.
  const cumBed = found.findIndex(x => x.phrase === 'sofa cum bed');
  const mainPhrase = cumBed !== -1 && base.endsWith('sofa') ? 'sofa cum bed' : base;
  if (cumBed !== -1) found.splice(cumBed, 1); // never tacked onto a non-sofa type
  // Keep the AI's word order, at most two phrases.
  const hint = found.sort((x, y) => x.at - y.at).slice(0, MAX_SHAPE_WORDS).map(x => x.phrase === 'l shape' ? 'L shape' : x.phrase).join(' ');
  return (hint ? `${hint} ${mainPhrase}` : mainPhrase).slice(0, 60);
}

export const olxSearchUrl = query => `https://www.olx.com.pk/items/q-${encodeURIComponent(String(query).trim().replace(/\s+/g, '-'))}`;

// Used when the AI can't tell the age from the photos.
export const DEFAULT_AGE_KEY = '3-5';

// OLX rule: when there is a market price for the item's type, the credit is
// this share of the OLX used median ("15% less than the OLX value"),
// adjusted for the item's condition. Overridable with the OLX_SHARE_PCT env var.
export const DEFAULT_OLX_SHARE_PCT = 85;
export const MIN_OLX_COMPARABLES = 3;
// The OLX median is a typical used item; better or worse condition moves it.
export const OLX_CONDITION_ADJ = { 'like-new': 1.10, good: 1.00, fair: 0.85, poor: 0.65 };
const OLX_RANGE = 0.05; // credit shown as −5% … +5% around the target
const MIN_CREDIT = 4000;

const roundTo500 = n => Math.round(n / 500) * 500;

// What the customer says they paid counts for half of the starting value when
// it's plausible; outside this ratio to the catalogue price it's ignored and
// the quote is flagged for a look.
const PAID_WEIGHT = 0.5;
const PAID_RATIO_MIN = 0.25;
const PAID_RATIO_MAX = 4;

// Same formula as ValuationEngine.calculate() in index.html, plus the
// optional price the customer paid (paidRs).
export function calculateCredit(typeKey, conditionKey, ageKey, materialKey, { paidRs = null } = {}) {
  const bench = BENCHMARKS[typeKey] || BENCHMARKS.other;
  const cond = CONDITION_RATES[conditionKey] || CONDITION_RATES.good;
  const ageFac = AGE_FACTORS[ageKey] || AGE_FACTORS[DEFAULT_AGE_KEY];
  const matFac = MATERIAL_FACTORS[materialKey] || 1.0;

  const catalogueBase = bench.base * matFac;
  const paid = Number(paidRs) > 0 ? Number(paidRs) : null;
  const paidRatio = paid ? paid / catalogueBase : null;
  const paidUsed = paid && paidRatio >= PAID_RATIO_MIN && paidRatio <= PAID_RATIO_MAX;
  // The price paid already reflects the material, so it isn't multiplied by it.
  const startValue = paidUsed ? catalogueBase * (1 - PAID_WEIGHT) + paid * PAID_WEIGHT : catalogueBase;
  const baseVal = startValue * ageFac;
  let minCredit = roundTo500(baseVal * cond.min);
  let maxCredit = roundTo500(baseVal * cond.max);
  if (minCredit < 4000) minCredit = 4000;
  if (maxCredit < minCredit + 2000) maxCredit = minCredit + 3000;

  return {
    typeKey, conditionKey, ageKey, materialKey,
    benchmark: bench.base,
    paid: paid ? { rs: paid, used: Boolean(paidUsed), weight: paidUsed ? PAID_WEIGHT : 0, ratio: Math.round(paidRatio * 100) / 100 } : null,
    startValue: Math.round(startValue),
    ageFactor: ageFac,
    materialFactor: matFac,
    conditionRate: { min: cond.min, max: cond.max },
    minCredit,
    maxCredit,
  };
}

export function median(values) {
  const v = values.filter(n => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

// Prices from the OLX market when there are enough matching listings:
//   credit = OLX median × sharePct × condition adjustment (±5% range).
// Otherwise keeps the calculateCredit() (catalogue) result. Either way the
// catalogue numbers are kept under `catalogue` for comparison.
// comparables: [{ source, listingType, priceRs, similarity }]
export function priceFromMarket(credit, comparables, { sharePct = DEFAULT_OLX_SHARE_PCT, conditionKey, minCount = MIN_OLX_COMPARABLES } = {}) {
  const olxUsed = (comparables || []).filter(c =>
    c && c.source === 'olx' && c.listingType === 'used' &&
    (c.similarity === 'high' || c.similarity === 'medium') && c.priceRs > 0);
  const olxMedian = median(olxUsed.map(c => c.priceRs));
  const conditionAdj = OLX_CONDITION_ADJ[conditionKey || credit.conditionKey] || 1;
  const result = {
    ...credit,
    basis: 'catalogue',
    catalogue: { minCredit: credit.minCredit, maxCredit: credit.maxCredit },
    olx: { count: olxUsed.length, median: olxMedian, sharePct, conditionAdj, target: null },
  };
  if (olxUsed.length >= minCount && olxMedian) {
    const target = olxMedian * sharePct / 100 * conditionAdj;
    result.basis = 'olx';
    result.olx.target = Math.round(target);
    result.minCredit = Math.max(MIN_CREDIT, roundTo500(target * (1 - OLX_RANGE)));
    result.maxCredit = Math.max(result.minCredit + 1000, roundTo500(target * (1 + OLX_RANGE)));
  }
  return result;
}

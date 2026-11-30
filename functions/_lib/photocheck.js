// Shots the photo guide asks customers for, and the AI check of one photo.
// The customer-facing wording (English/Urdu tips) lives in index.html; the AI
// only returns fixed fields from this schema, never text for customers.
// Keep SHOTS in sync with PQ_SHOTS / PQ_SHOT_LISTS in index.html.

import { BENCHMARKS } from './valuation.js';
import { parseModelJson } from './pricing.js';

// Shot key → what it is, for the AI (and admin labels).
export const SHOTS = {
  whole: 'the whole item from the front, fully in frame',
  side: 'the item from the side or at an angle',
  fabric: 'a close-up of the upholstery fabric or leather texture',
  seat: 'the seat cushions, close enough to see sagging or wear',
  surface: 'a close-up of the wood, laminate, glass or other surface finish',
  headboard: 'a close-up of a bed headboard',
  top: 'a close-up of a table top surface',
  chair: 'one chair of a dining set, close enough to see its build',
  joint: 'a close-up of a joint, corner, rail or where parts connect',
  legs: 'the legs, base or underside',
  inside: 'the inside of a wardrobe or cabinet with doors open',
  hardware: 'hinges, handles, drawer runners or locks',
  edge: 'a close-up of a panel edge (shows solid wood vs MDF/chipboard)',
  damage: 'a close-up of damage: a stain, tear, scratch, chip, crack or break',
  label: 'a brand label, tag or maker mark',
};

export const SHOT_LABELS = {
  whole: 'Whole item', side: 'Side', fabric: 'Fabric close-up', seat: 'Seat cushions', surface: 'Surface close-up',
  headboard: 'Headboard', top: 'Table top', chair: 'One chair', joint: 'Joint close-up', legs: 'Legs / underside',
  inside: 'Inside', hardware: 'Hinges / handles', edge: 'Panel edge', damage: 'Damage', label: 'Brand label',
};

// Which shots each furniture group asks for (the first ones are "needed",
// damage and label are "if any").
export function shotsForType(typeKey) {
  const k = String(typeKey || '');
  if (k.startsWith('sofa-')) return ['whole', 'side', 'fabric', 'seat', 'legs', 'damage', 'label'];
  if (k.startsWith('bed-') || k === 'dresser') return ['whole', 'headboard', 'joint', 'legs', 'surface', 'damage', 'label'];
  if (k.startsWith('dining-')) return ['whole', 'top', 'chair', 'joint', 'damage', 'label'];
  if (k.startsWith('storage-') || k === 'shelf' || k === 'credenza') return ['whole', 'inside', 'hardware', 'edge', 'damage', 'label'];
  return ['whole', 'side', 'surface', 'joint', 'damage', 'label'];
}

function schemaFor(shots) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['shot', 'isFurniture', 'inFrame', 'tooFar', 'showsMaterial', 'damageVisible', 'blurry'],
    properties: {
      shot: { type: 'string', enum: [...shots, 'other'] },
      isFurniture: { type: 'boolean' },
      inFrame: { type: 'boolean' },
      tooFar: { type: 'boolean' },
      showsMaterial: { type: 'boolean' },
      damageVisible: { type: 'boolean' },
      blurry: { type: 'boolean' },
    },
  };
}

// Checks one small photo (data URL). Returns { result, neurons }.
export async function checkPhoto(env, dataUrl, typeKey, model) {
  const shots = shotsForType(typeKey);
  const typeName = BENCHMARKS[typeKey] ? BENCHMARKS[typeKey].name : 'piece of furniture';
  const prompt = `A customer is photographing their ${typeName} so a furniture trade-in business can value it. Classify this one photo.
- shot: which of these it mainly shows: ${shots.map(s => `${s} = ${SHOTS[s]}`).join('; ')}; or "other".
- isFurniture: does it show furniture at all?
- inFrame: for whole/side shots, is the entire item visible (not cut off)? For close-ups, true if the detail is clearly in view.
- tooFar: is the item so small or far away that details can't be seen?
- showsMaterial: can you see the material texture or finish clearly enough to judge quality?
- damageVisible: is any damage visible (stain, tear, scratch, chip, crack, break, sagging)?
- blurry: is it out of focus or shaken?
Reply with JSON only.`;
  const [name, variant] = String(model).split('#');
  const inputs = {
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: dataUrl } }, { type: 'text', text: prompt }] }],
    response_format: { type: 'json_schema', json_schema: { name: 'photo_check', schema: schemaFor(shots), strict: true } },
    max_tokens: 300,
    temperature: 0.1,
  };
  if (variant === 'nothink') inputs.chat_template_kwargs = { enable_thinking: false };
  const out = await env.AI.run(name, inputs);
  const raw = parseModelJson(out);
  const bool = v => v === true || v === 'true';
  const result = {
    shot: [...shots, 'other'].includes(raw.shot) ? raw.shot : 'other',
    isFurniture: bool(raw.isFurniture),
    inFrame: bool(raw.inFrame),
    tooFar: bool(raw.tooFar),
    showsMaterial: bool(raw.showsMaterial),
    damageVisible: bool(raw.damageVisible),
    blurry: bool(raw.blurry),
  };
  return { result, neurons: Number(out && out.usage && out.usage.neurons) || 0 };
}

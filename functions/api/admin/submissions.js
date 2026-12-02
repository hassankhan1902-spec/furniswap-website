// GET /api/admin/submissions?tab=review|approved|sent|all&pageToken=...
// One page (50) of submissions, newest first, with status and AI price range.
import { adminJson } from './_middleware.js';
import { getAccessToken, listSubmissionFolders } from '../../_lib/drive.js';
import { STALE_PRICING_MS, aiEnabled, currentModel } from '../../_lib/pricing.js';
import { BENCHMARKS } from '../../_lib/valuation.js';

const PAGE_SIZE = 50;
const TAB_STATUSES = {
  review: ['new', 'pricing', 'priced', 'failed'],
  approved: ['approved'],
  sent: ['sent'],
  all: [],
};

export async function onRequestGet({ env, data, request }) {
  const url = new URL(request.url);
  const tab = TAB_STATUSES[url.searchParams.get('tab')] ? url.searchParams.get('tab') : 'all';
  const pageToken = (url.searchParams.get('pageToken') || '').slice(0, 2000);
  const token = await getAccessToken(env);
  const { files, nextPageToken } = await listSubmissionFolders(env, token, { statuses: TAB_STATUSES[tab], pageSize: PAGE_SIZE, pageToken });
  const now = Date.now();
  const items = files.map(f => {
    const p = f.appProperties || {};
    let status = p.status || 'new';
    if (status === 'pricing' && now - Number(p.pricingStartedAt || 0) > STALE_PRICING_MS) status = 'stalled';
    const m = /^(FS-\d{8}-[A-Z0-9]{4})\s*-\s*(.*)$/.exec(f.name || '');
    return {
      folderId: f.id,
      id: p.fsId || (m ? m[1] : f.name),
      customerName: m ? m[2] : '',
      createdTime: f.createdTime,
      status,
      minCredit: p.minCredit ? Number(p.minCredit) : null,
      maxCredit: p.maxCredit ? Number(p.maxCredit) : null,
      finalCredit: p.finalCredit ? Number(p.finalCredit) : null,
      typeKey: p.typeKey || null,
      flags: p.flags ? p.flags.split(',').filter(Boolean) : [],
      error: p.error || null,
      source: p.source === 'sales' ? 'sales' : 'website',
    };
  });
  return adminJson(200, {
    ok: true,
    admin: data.adminEmail,
    aiEnabled: aiEnabled(env),
    queueEnabled: Boolean(env.PRICING_QUEUE),
    model: currentModel(env),
    types: Object.fromEntries(Object.entries(BENCHMARKS).map(([k, v]) => [k, v.name])),
    tab,
    items,
    nextPageToken,
  });
}

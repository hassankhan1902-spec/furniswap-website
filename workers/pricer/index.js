// furniswap-pricer: prices photo-quote uploads in the background.
//
// The website (Cloudflare Pages) puts { folderId } on the "furniswap-pricing"
// queue for every upload. This Worker takes one message at a time and asks the
// website to price it (POST /api/internal/price), staying connected until it's
// done, so pricing is never cut off. Failures are retried with a delay.
// Every 10 minutes a cron asks the website to re-queue anything still "new"
// or stalled (POST /api/internal/sweep).
//
// All pricing code lives in the Pages project (functions/_lib/); this Worker
// holds no Google or AI credentials.
//
// Deployed through the Cloudflare API (no build step). Settings:
//   SITE_URL      plain text, e.g. https://furniswap.pk
//   INTERNAL_KEY  secret, the same value as on the Pages project
//   queue consumer: furniswap-pricing, batch size 1, max retries 3, concurrency 3
//   crons: */10 * * * *   (sweep)
//          0 3 * * *      (daily report email, 08:00 Pakistan time)

const PRICE_TIMEOUT_MS = 4 * 60 * 1000;
const DAILY_REPORT_CRON = '0 3 * * *';

async function callSite(env, path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PRICE_TIMEOUT_MS);
  try {
    const res = await fetch(new URL(path, env.SITE_URL).toString(), {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-internal-key': env.INTERNAL_KEY },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } catch (err) {
    return { status: 0, data: { code: err && err.name === 'AbortError' ? 'timeout' : 'fetch_failed' } };
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async queue(batch, env) {
    for (const msg of batch.messages) {
      const body = msg.body || {};
      const { status, data } = await callSite(env, '/api/internal/price', { folderId: body.folderId, force: body.force === true });
      console.log(JSON.stringify({ folderId: body.folderId, from: body.from, attempt: msg.attempts, status, code: data.code || null }));
      if (status === 200 || status === 400 || status === 404) {
        msg.ack();
      } else if (status === 429) {
        msg.retry({ delaySeconds: 3600 }); // out of daily AI allowance
      } else {
        msg.retry({ delaySeconds: 60 * Math.min(msg.attempts, 10) });
      }
    }
  },

  async scheduled(event, env, ctx) {
    if (event.cron === DAILY_REPORT_CRON) {
      ctx.waitUntil(callSite(env, '/api/internal/daily-report').then(r => console.log(JSON.stringify({ dailyReport: r.status, ...r.data }))));
      return;
    }
    ctx.waitUntil(callSite(env, '/api/internal/sweep').then(r => console.log(JSON.stringify({ sweep: r.status, ...r.data }))));
  },

  async fetch() {
    return new Response('FurniSwap pricer: nothing to see here.', { status: 404 });
  },
};

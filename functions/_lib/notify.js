// New-upload email notification via the Cloudflare Email Sending REST API.
// (Pages Functions have no send_email binding, so this uses fetch + an API token.)
//
// Environment variables (Cloudflare Pages → Settings → Variables and Secrets):
//   NOTIFY_EMAIL_TO      where notifications go; comma-separated for several (required)
//   CF_ACCOUNT_ID        Cloudflare account ID (required)
//   CF_EMAIL_API_TOKEN   API token with "Email Sending: Send" permission (required, secret)
//   NOTIFY_EMAIL_FROM    sender address on an onboarded domain (default quotes@furniswap.pk)
//
// If any required value is missing, notifications are silently skipped.

const SITE = 'https://furniswap.pk';

export function hasEmailConfig(env) {
  return !!(env.NOTIFY_EMAIL_TO && env.CF_ACCOUNT_ID && env.CF_EMAIL_API_TOKEN);
}

export async function sendUploadNotification(env, submission) {
  if (!hasEmailConfig(env)) return;
  const { id, customer, photos, driveFolderId, createdAt, lang } = submission;
  const to = String(env.NOTIFY_EMAIL_TO).split(',').map(s => s.trim()).filter(Boolean);
  const from = env.NOTIFY_EMAIL_FROM || 'quotes@furniswap.pk';
  const driveUrl = `https://drive.google.com/drive/folders/${driveFolderId}`;
  const waUrl = `https://wa.me/${customer.whatsapp}`;
  const adminUrl = `${SITE}/admin`;
  const when = new Date(createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' });

  const text = [
    `New photo quote: ${id}`,
    '',
    `Name:      ${customer.name}`,
    `WhatsApp:  +${customer.whatsapp}  (${waUrl})`,
    `Photos:    ${photos.length}`,
    `Language:  ${lang === 'ur' ? 'Urdu' : 'English'}`,
    `Received:  ${when} (PKT)`,
    '',
    `Photos in Google Drive: ${driveUrl}`,
    `Admin page: ${adminUrl}`,
  ].join('\n');

  const row = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#666">${k}</td><td style="padding:4px 0">${v}</td></tr>`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#222">
<h2 style="margin:0 0 12px">New photo quote <span style="color:#888;font-weight:normal">${esc(id)}</span></h2>
<table style="border-collapse:collapse">
${row('Name', esc(customer.name))}
${row('WhatsApp', `<a href="${waUrl}">+${esc(customer.whatsapp)}</a>`)}
${row('Photos', photos.length)}
${row('Language', lang === 'ur' ? 'Urdu' : 'English')}
${row('Received', `${esc(when)} (PKT)`)}
</table>
<p style="margin-top:16px"><a href="${driveUrl}" style="background:#1a73e8;color:#fff;padding:9px 14px;border-radius:6px;text-decoration:none">Open photos in Drive</a>
&nbsp; <a href="${adminUrl}">Admin page</a></p>
</div>`;

  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/email/sending/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CF_EMAIL_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: to.length === 1 ? to[0] : to,
      from: { address: from, name: 'FurniSwap Quotes' },
      subject: `New photo quote: ${customer.name} (${photos.length} photo${photos.length === 1 ? '' : 's'})`,
      text,
      html,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    console.error('upload notification email failed:', res.status, JSON.stringify(data.errors || data).slice(0, 500));
  }
}

// The 1 PM team email, from buildTeamReport in report.js. One section per
// expert; the ones that need the owner come first. Returns { subject, text, html }.
export function teamReportEmail(r) {
  const y = r.last24h;
  const q = r.quotes;
  const day = new Date(r.today + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
  const stageLabel = k => (r.stages.find(s => s.key === k) || {}).label || k;
  const age = d => (d < 1 ? 'photos sent in the last day' : `photos sent ${many(d, 'day', 'days')} ago`);
  const MAX_ROWS = 10;
  const rows = (list, line) => [
    ...list.slice(0, MAX_ROWS).map(line),
    ...(list.length > MAX_ROWS ? [`and ${list.length - MAX_ROWS} more`] : []),
  ];
  const quoteRows = list => rows(list, i => `${i.name} (${age(i.days)})`);
  const noQuotes = { act: true, parts: [{ head: 'Could not read the quotes this time. Please check the Quotes page.' }] };

  // act: needs the owner today. parts: { head, items } blocks; none = `nothing`.
  const planFor = (kind, nothing) => {
    if (!r.plan) return { parts: [{ head: 'The posting plan is not connected to this email yet.' }] };
    const planned = r.plan.filter(p => p.kind === kind);
    const on = (label, test) => {
      const items = planned.filter(test).map(p => p.title);
      return { head: items.length ? `Planned for ${label}:` : `Nothing planned for ${label}.`, items };
    };
    return planned.length ? { parts: [on('today', p => p.day === r.today), on('tomorrow', p => p.day !== r.today)] } : { nothing };
  };
  const list = (n, one, more, items) => (n ? [{ head: `${many(n, one, more)}`, items }] : []);

  const sections = [
    {
      who: 'Mr. Sales', link: ['Open the follow-up list', `${SITE}/customers`],
      act: r.due.length > 0 || r.noNextStep > 0, nothing: 'Nobody to message today.',
      parts: [
        ...list(r.due.length, 'customer to message today:', r.due.length === 40 ? 'or more customers to message today:' : 'customers to message today:', // the list stops at 40
          rows(r.due, c => `${c.name}${c.business ? ` (${c.business})` : ''}: ${stageLabel(c.stage)}${c.follow_up < r.today ? ', overdue' : ''}`)),
        ...list(r.noNextStep, 'active customer has no follow-up date.', 'active customers have no follow-up date.'),
      ],
    },
    {
      who: 'Mr. Pricing', link: ['Open the quotes', `${SITE}/admin`],
      nothing: 'No quotes are waiting.',
      ...(q ? {
        act: q.toApprove.length + q.notSent.length > 0,
        parts: [
          ...list(q.toApprove.length, 'quote waiting for your approval:', 'quotes waiting for your approval:', quoteRows(q.toApprove)),
          ...list(q.notSent.length, 'approved quote not marked as sent:', 'approved quotes not marked as sent:', quoteRows(q.notSent)),
        ],
      } : noQuotes),
    },
    {
      who: 'Mr. Website', link: ['Open the quotes', `${SITE}/admin`],
      nothing: 'No quote requests are stuck.',
      ...(q ? {
        act: q.stuck.length > 0,
        parts: list(q.stuck.length, 'quote request is stuck and has no price yet:', 'quote requests are stuck and have no price yet:', quoteRows(q.stuck)),
      } : noQuotes),
    },
    {
      who: 'Mr. Outreach', link: ['Open the customers', `${SITE}/customers`],
      act: r.outreachDue > 0, nothing: 'No outreach follow-ups are due.',
      parts: list(r.outreachDue, 'outreach follow-up is due.', 'outreach follow-ups are due.'),
    },
    { who: 'Mr. Instagram', ...planFor('post', 'No posts are planned for today or tomorrow.') },
    { who: 'Mr. Reels', ...planFor('reel', 'No reels are planned for today or tomorrow.') },
    {
      who: 'Mr. Business Analyst', nothing: 'Nothing new was recorded in the last 24 hours.',
      parts: y.newCustomers + y.quotesApproved + y.quotesSent + y.swapsDone ? [{
        head: 'Recorded in the last 24 hours:',
        items: [`New customers: ${y.newCustomers}`, `Quotes approved: ${y.quotesApproved}`, `Quotes sent: ${y.quotesSent}`, `Swaps done: ${y.swapsDone}`],
      }] : [],
    },
  ].map(s => ({ ...s, parts: s.parts || [] }));

  const needsYou = sections.filter(s => s.act);
  const ordered = [...needsYou, ...sections.filter(s => !s.act)];
  const intro = needsYou.length ? `Needs you today: ${needsYou.map(s => s.who).join(', ')}.` : 'Nothing needs you today.';
  const footer = 'This email shows only what is recorded on the website and the Customers page. It cannot see WhatsApp chats, and it cannot confirm that a planned post went out.';

  const text = [
    'FurniSwap team report', day, '', intro,
    ...ordered.flatMap(s => ['', s.who.toUpperCase(),
      ...(s.parts.length ? s.parts.flatMap(p => [p.head, ...(p.items || []).map(i => `  - ${i}`)]) : [s.nothing]),
      ...(s.act && s.link ? [`${s.link[0]}: ${s.link[1]}`] : [])]),
    '', footer,
  ].join('\n');

  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1A1A1A;background:#F5EFE6;padding:20px 12px">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:22px">
<h1 style="margin:0 0 2px;font:600 26px Georgia,serif">Team report</h1>
<p style="margin:0 0 12px;color:#666">${esc(day)}</p>
<p style="margin:0;font-weight:700">${esc(intro)}</p>
${ordered.map(s => `<div style="border-top:1px solid #D7C6B3;margin-top:18px;padding-top:14px">
<h2 style="margin:0 0 4px;font:600 19px Georgia,serif;color:${s.act ? '#C45C2A' : '#1A1A1A'}">${esc(s.who)}</h2>
${s.parts.length ? s.parts.map(p => `<p style="margin:6px 0 0">${esc(p.head)}</p>${p.items && p.items.length ? `<ul style="margin:4px 0 0;padding-left:20px">${p.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}`).join('') : `<p style="margin:6px 0 0;color:#666">${esc(s.nothing)}</p>`}
${s.act && s.link ? `<p style="margin:10px 0 0"><a href="${s.link[1]}" style="color:#C45C2A;font-weight:700">${s.link[0]}</a></p>` : ''}
</div>`).join('\n')}
<p style="border-top:1px solid #D7C6B3;margin:20px 0 0;padding-top:12px;font-size:12px;color:#666">${footer}</p>
</div></div>`;

  return { subject: needsYou.length ? `FurniSwap team report: ${many(needsYou.length, 'area needs', 'areas need')} you today` : 'FurniSwap team report: nothing needs you today', text, html };
}

// Sends the team email. Returns true when sent.
export async function sendDailyReport(env, r) {
  if (!hasEmailConfig(env)) return false;
  const to = String(env.NOTIFY_EMAIL_TO).split(',').map(s => s.trim()).filter(Boolean);
  const from = env.NOTIFY_EMAIL_FROM || 'quotes@furniswap.pk';
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/email/sending/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CF_EMAIL_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: to.length === 1 ? to[0] : to,
      from: { address: from, name: 'FurniSwap Team' },
      ...teamReportEmail(r),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    console.error('daily report email failed:', res.status, JSON.stringify(data.errors || data).slice(0, 500));
    return false;
  }
  return true;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

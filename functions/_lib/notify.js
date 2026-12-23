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

// Morning email: the daily report from report.js. Returns true when sent.
export async function sendDailyReport(env, r) {
  if (!hasEmailConfig(env)) return false;
  const to = String(env.NOTIFY_EMAIL_TO).split(',').map(s => s.trim()).filter(Boolean);
  const from = env.NOTIFY_EMAIL_FROM || 'quotes@furniswap.pk';
  const crmUrl = `${SITE}/customers`;
  const y = r.last24h;
  const day = new Date(r.today + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const rs = n => (n == null ? '' : `Rs ${Number(n).toLocaleString('en-PK')}`);
  const stageLabel = k => (r.stages.find(s => s.key === k) || {}).label || k;
  const late = c => c.follow_up < r.today;
  const pipeline = r.stages.filter(s => s.key !== 'lost').map(s => `${s.label}: ${s.n}`).join('  ·  ');

  const lines = [
    `FurniSwap: ${day}`,
    '',
    'Last 24 hours',
    `  New customers:   ${y.newCustomers}`,
    `  Quotes approved: ${y.quotesApproved}`,
    `  Quotes sent:     ${y.quotesSent}`,
    `  Swaps done:      ${y.swapsDone}`,
    `  Messages/calls logged: ${y.messagesLogged}`,
    '',
    `Message today (${r.due.length})`,
    ...(r.due.length ? r.due.map(c => `  - ${c.name}${c.business ? ` (${c.business})` : ''}: ${stageLabel(c.stage)}${c.credit != null ? `, ${rs(c.credit)}` : ''}${late(c) ? '  [overdue]' : ''}`) : ['  Nobody. Nice work.']),
    ...(r.outreachDue ? ['', `Outreach leads to message today: ${r.outreachDue}`] : []),
    ...(r.noNextStep ? ['', `Customers with no next step set: ${r.noNextStep}`] : []),
    '',
    `Pipeline: ${pipeline}`,
    '',
    `Open the follow-up list: ${crmUrl}`,
  ];

  const stat = (n, label) => `<td style="padding:10px 14px;background:#FAF7F2;border-radius:8px;text-align:center">
    <div style="font-size:22px;font-weight:700;color:#C45C2A">${n}</div><div style="font-size:12px;color:#666">${label}</div></td>`;
  const dueRows = r.due.map(c => `<tr>
    <td style="padding:6px 10px 6px 0;border-bottom:1px solid #eee">${esc(c.name)}${c.business ? `<br><span style="color:#888;font-size:12px">${esc(c.business)}</span>` : ''}</td>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;font-size:13px">${esc(stageLabel(c.stage))}${c.credit != null ? `<br><span style="color:#888">${rs(c.credit)}</span>` : ''}</td>
    <td style="padding:6px 0;border-bottom:1px solid #eee;font-size:13px;color:${late(c) ? '#A33A2A' : '#C45C2A'}">${late(c) ? 'Overdue' : 'Today'}</td>
  </tr>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1A1A1A;background:#F5EFE6;padding:20px">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:22px">
<h2 style="margin:0 0 4px;font-family:Georgia,serif">Good morning</h2>
<p style="margin:0 0 16px;color:#666">${esc(day)}</p>
<p style="margin:0 0 8px;font-weight:700">Last 24 hours</p>
<table style="border-collapse:separate;border-spacing:6px;margin:0 -6px 14px"><tr>
${stat(y.newCustomers, 'new customers')}${stat(y.quotesApproved, 'quotes approved')}${stat(y.quotesSent, 'quotes sent')}${stat(y.swapsDone, 'swaps done')}
</tr></table>
<p style="margin:0 0 8px;font-weight:700">Message today (${r.due.length})</p>
${r.due.length ? `<table style="border-collapse:collapse;width:100%">${dueRows}</table>` : '<p style="color:#4A6741;margin:0">Nobody is waiting. Nice work.</p>'}
${r.outreachDue ? `<p style="margin:14px 0 0">Outreach leads to message today: <b>${r.outreachDue}</b></p>` : ''}
${r.noNextStep ? `<p style="margin:8px 0 0;color:#9A6B12">${r.noNextStep} customer${r.noNextStep === 1 ? ' has' : 's have'} no next step set.</p>` : ''}
<p style="margin:20px 0 0"><a href="${crmUrl}" style="background:#C45C2A;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:700">Open the follow-up list</a></p>
<p style="margin:18px 0 0;font-size:12px;color:#888">${esc(pipeline)}</p>
</div></div>`;

  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/email/sending/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CF_EMAIL_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: to.length === 1 ? to[0] : to,
      from: { address: from, name: 'FurniSwap Daily' },
      subject: `FurniSwap today: ${r.due.length} to message, ${y.newCustomers} new`,
      text: lines.join('\n'),
      html,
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

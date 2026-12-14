// Every /api/admin/* request must carry a valid admin session (the shared
// admin password, see functions/_lib/adminauth.js and /api/admin-login).
import { verifyAdminSession } from '../../_lib/adminauth.js';
import { hasGoogleCredentials } from '../../_lib/drive.js';

export async function onRequest(context) {
  const auth = await verifyAdminSession(context.request, context.env);
  if (!auth.ok) return adminJson(auth.status, { ok: false, error: auth.error, code: auth.code });
  // Customer records (/api/admin/crm/*) live in D1 only and work without Drive.
  const isCrm = new URL(context.request.url).pathname.startsWith('/api/admin/crm/');
  if (!isCrm && !hasGoogleCredentials(context.env)) return adminJson(503, { ok: false, error: 'Google Drive is not configured.' });
  // Shared password: actions are recorded as "team" rather than a person.
  context.data.adminEmail = 'team';
  try {
    return await context.next();
  } catch (err) {
    console.error('admin api failed:', err && err.stack ? err.stack : err);
    return adminJson(500, { ok: false, error: 'Something went wrong.', code: (err && err.code) || 'internal' });
  }
}

export function adminJson(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

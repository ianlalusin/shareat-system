import { inboxPulse } from '@shareat/domain';
import { currentSession } from '@/lib/session';
import { withOrgPrincipal } from '@/app/expenses/lib';

export const dynamic = 'force-dynamic';

/**
 * T-665 S0b - what the inbox poller asks every 10 seconds (and the sidebar every 30): the newest customer-message time and the count of open conversations waiting for an answer,
 * for the stores the signed-in person may answer for (`reply_social_messages`, the same scope as /inbox). No message text. 401 without a session, 403 without the capability at any
 * store. Never cached.
 * shortcut: polling every 10 s; upgrade to server-sent events or the Firestore mirror only if the request load shows up in the performance feed.
 */
export async function GET(): Promise<Response> {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  const session = await currentSession();
  if (!session) return new Response(JSON.stringify({ ok: false }), { status: 401, headers });
  const { actor } = session;
  const pulse = await withOrgPrincipal(actor.orgId, (tx) => inboxPulse(tx, actor));
  if (!pulse) return new Response(JSON.stringify({ ok: false }), { status: 403, headers });
  return new Response(JSON.stringify({ ok: true, ...pulse }), { status: 200, headers });
}

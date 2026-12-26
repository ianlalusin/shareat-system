/**
 * T-778 WO-5 - the glue of the `/api/pos/online/*` doors: a signed-in person on a paired tablet, online only. The store and the pairing come from
 * the tablet's cookie, never from the request; `record_sale` and every rule are judged by the domain (`packages/domain/src/site/staff.ts`).
 */
import type { Actor } from '@shareat/auth';
import type { Tx } from '@shareat/db';
import { withOrgPrincipal } from '@/app/expenses/lib';
import { fail, guarded, json, POS_UNPAIRED, readCappedText, tabletPairing } from '@/lib/pos-api';
import { isAllowedFetchSite } from '@/lib/same-origin';
import { currentSession } from '@/lib/session';

const MAX_BODY_BYTES = 4 * 1024;

export interface OnlineBase {
  storeId: string;
  pairingId: string;
}

async function doorway(): Promise<{ actor: Actor; base: OnlineBase } | Response> {
  const session = await currentSession();
  if (!session) return fail(401, 'Sign in to see online orders.');
  const pairing = await tabletPairing();
  if (!pairing || pairing.orgId !== session.actor.orgId) return fail(401, POS_UNPAIRED);
  return { actor: session.actor, base: { storeId: pairing.storeId, pairingId: pairing.pairingId } };
}

export async function onlineRead(name: string, run: (tx: Tx, actor: Actor, base: OnlineBase) => Promise<object>): Promise<Response> {
  return guarded(name, async () => {
    const door = await doorway();
    if (door instanceof Response) return door;
    const result = await withOrgPrincipal(door.actor.orgId, (tx) => run(tx, door.actor, door.base));
    return json(200, { ok: true, ...result });
  });
}

/** Body `{ orderId, ...fields }`. 200 with the result; 409 with a refusal sentence; 401 / 403 as the other POS doors. */
export async function onlineAction(
  name: string,
  req: Request,
  run: (tx: Tx, actor: Actor, input: OnlineBase & { orderId: string }, body: Record<string, unknown>) => Promise<object>,
): Promise<Response> {
  return guarded(name, async () => {
    if (!isAllowedFetchSite(req.headers)) return fail(403, 'Cross-site request refused.');
    const door = await doorway();
    if (door instanceof Response) return door;
    if (!/^application\/json\s*(;|$)/i.test(req.headers.get('content-type') ?? '')) return fail(415, 'Send the request as application/json.');
    let body: unknown;
    try {
      body = JSON.parse(await readCappedText(req, MAX_BODY_BYTES));
    } catch (err) {
      if (err instanceof SyntaxError) return fail(400, 'The request body is not valid JSON.');
      throw err;
    }
    const b = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    if (typeof b.orderId !== 'string') return fail(400, 'Say which order.');
    const orderId = b.orderId;
    const result = await withOrgPrincipal(door.actor.orgId, (tx) => run(tx, door.actor, { ...door.base, orderId }, b));
    return json(200, { ok: true, ...result });
  });
}

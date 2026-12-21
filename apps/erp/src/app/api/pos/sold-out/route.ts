import { clearSoldOut, markSoldOut } from '@shareat/domain';
import { currentSession } from '@/lib/session';
import { fail, guarded, json, POS_UNPAIRED, readCappedText, tabletPairing } from '@/lib/pos-api';
import { withOrgPrincipal } from '@/app/expenses/lib';
import { isAllowedFetchSite } from '@/lib/same-origin';

export const dynamic = 'force-dynamic';

/**
 * T-654 S2 - "Sold out today" / "Available again" from the POS. A person session AND the paired tablet are required (the senior-id-check pair); the store is the pairing's, never a request
 * value; the domain judges `record_sale` at that store. Online only: a sold-out mark is the store's shared truth, so it is never queued on one tablet. The answer is { ok, wrote }; every other
 * tablet greys the item within one poll (the mark bumps `state_version`).
 *
 * POST with a JSON body { menuItemId, variantId?, soldOut }.
 */
export async function POST(req: Request): Promise<Response> {
  return guarded('sold-out', async () => {
    if (!isAllowedFetchSite(req.headers)) return fail(403, 'Cross-site request refused.');
    const session = await currentSession();
    if (!session) return fail(401, 'Sign in to mark an item sold out.');
    const pairing = await tabletPairing();
    if (!pairing || pairing.orgId !== session.actor.orgId) return fail(401, POS_UNPAIRED);
    if (!/^application\/json\s*(;|$)/i.test(req.headers.get('content-type') ?? '')) return fail(415, 'Send the item as application/json.');
    let body: unknown;
    try {
      body = JSON.parse(await readCappedText(req));
    } catch (err) {
      if (err instanceof SyntaxError) return fail(400, 'The request body is not valid JSON.');
      throw err;
    }
    const b = (body ?? {}) as { menuItemId?: unknown; variantId?: unknown; soldOut?: unknown };
    if (typeof b.menuItemId !== 'string') return fail(400, 'Say which menu item.');
    if (b.variantId !== undefined && b.variantId !== null && typeof b.variantId !== 'string') return fail(400, 'The size must be text.');
    if (typeof b.soldOut !== 'boolean') return fail(400, 'Say whether it is sold out (true) or available again (false).');
    const input = { storeId: pairing.storeId, menuItemId: b.menuItemId, variantId: (b.variantId as string | null | undefined) ?? null };
    const r = await withOrgPrincipal(session.actor.orgId, (tx) => (b.soldOut ? markSoldOut(tx, session.actor, input) : clearSoldOut(tx, session.actor, input)));
    return json(200, { ok: true, wrote: r.wrote });
  });
}

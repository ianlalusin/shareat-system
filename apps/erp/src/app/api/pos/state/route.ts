import { supersededNoticeForTablet } from '@shareat/auth';
import { readPosState } from '@shareat/domain';
import { currentSession } from '@/lib/session';
import { fail, guarded, json, notModified, tabletPairing } from '@/lib/pos-api';
import { effectiveStore } from '@/app/pos/lib';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * T-525 R8 - the 3-second poll. A live person session is required. The store is `effectiveStore(pairing, ?storeId)`: the paired tablet's own store, and a different `storeId` is 403; with no pairing the `storeId`
 * query (a server phone or the kitchen screen). The domain judges store scope BEFORE the cheap `state_version` check, so a 304 never confirms another
 * store's version. `since` that is missing or not a plain non-negative whole number means "I hold nothing": always a 200.
 */
export async function GET(req: Request): Promise<Response> {
  return guarded('state', async () => {
    const session = await currentSession();
    if (!session) {
      // T-676 R5: a cashier signed out because ANOTHER tablet signed in is told which one (the tablet's own newest sign-in, found from its cookie; nothing else leaks).
      const own = await tabletPairing();
      const notice = own ? await supersededNoticeForTablet(own) : null;
      return json(401, { ok: false, error: 'Sign in to see the floor.', signedOut: true, ...(notice ? { reason: 'superseded', byTablet: notice.byTablet } : {}) });
    }
    const q = new URL(req.url).searchParams;
    const pairing = await tabletPairing();
    const paired = pairing && pairing.orgId === session.actor.orgId ? pairing : null;
    const chosen = effectiveStore(paired, q.get('storeId') ?? undefined);
    if (chosen.refused) return fail(403, 'This tablet works at one store only.');
    const storeId = chosen.storeId;
    if (!storeId || !UUID.test(storeId)) return fail(400, 'Say which store to read.');
    const stationId = q.get('stationId');
    if (stationId !== null && !UUID.test(stationId)) return fail(400, 'That kitchen station is not valid.');
    const raw = q.get('since') ?? '';
    const since = /^\d{1,15}$/.test(raw) ? Number(raw) : -1;
    const answer = await readPosState(session.actor, {
      storeId: storeId.toLowerCase(),
      since,
      touchLobby: paired !== null,
      ...(stationId ? { stationId: stationId.toLowerCase() } : {}),
    });
    if (answer.status === 'forbidden') return fail(403, 'You do not have access to this store.');
    const sigHeader: Record<string, string> = answer.signals ? { 'x-pos-signals': JSON.stringify(answer.signals) } : {};
    if (answer.status === 'not_modified') return notModified({ 'cache-control': 'no-store', ...sigHeader });
    return json(200, { ok: true, ...answer.body }, sigHeader);
  });
}

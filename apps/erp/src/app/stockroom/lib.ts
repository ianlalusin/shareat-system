/** T-785 S3: who is signed in on this stockroom phone, from its two cookies only. Never the ERP session cookie. */
import { resolveStockroomSession, type StockroomSession } from '@shareat/auth';
import { stockroomView, type StockroomView } from '@shareat/domain';
import { readPosTabletToken, readStockroomToken } from '../../lib/session';
import { withOrgPrincipal } from '../expenses/lib';

export async function stockroomSession(): Promise<StockroomSession | null> {
  return resolveStockroomSession(null, { sessionToken: await readStockroomToken(), pairingCookie: await readPosTabletToken() });
}

/** Null when the person may no longer put goods in a room here. */
export async function viewFor(session: StockroomSession): Promise<StockroomView> {
  return withOrgPrincipal(session.actor.orgId, (tx) => stockroomView(tx, session.actor, { storeId: session.storeId }));
}

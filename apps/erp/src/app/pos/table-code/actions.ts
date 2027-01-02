'use server';

/**
 * T-721 (diner app C1) - the cashier's "Table code" button: show, and re-issue, the code a diner joins an open dine-in table with. Online only; each call is the T-721 domain
 * function, which authorizes `record_sale` at the store FIRST and owns every refusal sentence (app off, POS off, take-out, closed table). ⛔ No rule here. A refusal comes back as a
 * RESULT, never a thrown error. The join link is signed from DINER_JOIN_SECRET and DINER_BASE_URL (environment, read per call): without them the code still works by typing.
 */
import { DinerRefusal, issueDinerJoinCode, reissueDinerJoinCode, type IssuedDinerCode } from '@shareat/domain';
import { requireActor } from '@/lib/session';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { tabletPairing } from '@/lib/pos-api';
import { withOrgPrincipal } from '../../expenses/lib';
import { actionStore } from '../_shell/action-store';

const ROUTE = '/pos';

export interface TableCodeView {
  code: string;
  version: number;
  /** ISO text. */
  expiresAt: string;
  joinUrl: string | null;
  tableLabel: string;
  storeName: string;
}

export type TableCodeResult = { ok: true; view: TableCodeView; signedOut?: number } | { ok: false; error: string; /** T-805: the diner app is off or the table is already closed, so a slip printing by itself stays silent. */ noSlip?: true };

const linkDeps = () => ({ secret: process.env.DINER_JOIN_SECRET ?? null, baseUrl: process.env.DINER_BASE_URL ?? null });
const viewOf = (v: IssuedDinerCode): TableCodeView => ({ code: v.code, version: v.version, expiresAt: v.expiresAt.toISOString(), joinUrl: v.joinUrl, tableLabel: v.tableLabel, storeName: v.storeName });

async function run(input: { storeId: string; sessionId: string }, reissue: boolean): Promise<TableCodeResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const pairing = await tabletPairing();
    const pairingId = pairing && pairing.orgId === actor.orgId && pairing.storeId.toLowerCase() === store.storeId ? pairing.pairingId : null;
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : '';
    const r = await withOrgPrincipal(actor.orgId, (tx) =>
      reissue ? reissueDinerJoinCode(tx, actor, { storeId: store.storeId, sessionId, pairingId }, linkDeps()) : issueDinerJoinCode(tx, actor, { storeId: store.storeId, sessionId, pairingId }, linkDeps()),
    );
    return { ok: true, view: viewOf(r), ...('signedOut' in r ? { signedOut: Number(r.signedOut) } : {}) };
  } catch (err) {
    const noSlip = err instanceof DinerRefusal && (err.code === 'DINER_OFF' || err.code === 'DINER_ENDED');
    return { ok: false, error: actionErrorMessage(err, reissue ? 'newTableCodeAction' : 'tableCodeAction'), ...(noSlip ? { noSlip: true as const } : {}) };
  }
}

/** The table's code (made if it has none). */
export async function tableCodeAction(input: { storeId: string; sessionId: string }): Promise<TableCodeResult> {
  return run(input, false);
}

/** "New code": the old code and QR stop working and every phone that joined under it must join again. */
export async function newTableCodeAction(input: { storeId: string; sessionId: string }): Promise<TableCodeResult> {
  return run(input, true);
}

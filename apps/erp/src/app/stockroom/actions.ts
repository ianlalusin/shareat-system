'use server';

/**
 * T-785 S3 and S4 (WO-24, WO-25) — the stockroom phone's actions. Each finds the person from the stockroom cookie and the phone's own cookie, never `requireActor`: the ERP session
 * cookie opens nothing here, and this session opens nothing else. They RETURN their answer, so what was typed stays on the screen.
 */
import { PIN_SESSION_TTL_MS, signInOnStockroomPhone, signOut, touchStockroomSession, AuthenticationError } from '@shareat/auth';
import { putAway, raiseItemOnTillCeiling, takeOut, type PutAwayReplyLine, type StockroomView, type TakeOutInput } from '@shareat/domain';
import { refuse } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import { errorMessage } from '../../lib/constraint-messages';
import { preSessionMessage, SIGN_IN_POLICY } from '../../lib/pre-session-message';
import { clearSessionCookie, clearStockroomCookie, readPosTabletToken, readSessionToken, readStockroomToken, setPosTabletCookie, setStockroomCookie } from '../../lib/session';
import { withOrgPrincipal } from '../expenses/lib';
import { stockroomSession, viewFor } from './lib';

export type SignInReply = { readonly ok: true; readonly view: StockroomView } | { readonly ok: false; readonly message: string; readonly waitSeconds?: number };
export type PutAwayReply =
  | { readonly ok: true; readonly lines: readonly PutAwayReplyLine[]; readonly view: StockroomView }
  | { readonly ok: false; readonly locked: true }
  | { readonly ok: false; readonly locked?: false; readonly message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, key: string): string => {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

export async function stockroomSignInAction(fd: FormData): Promise<SignInReply> {
  try {
    const cookieToken = await readPosTabletToken();
    const result = await raiseItemOnTillCeiling(() => signInOnStockroomPhone(null, { cookieToken, staffCode: str(fd, 'staffCode'), pin: str(fd, 'pin') }));
    // Whatever this browser was signed in as before ends: the phone holds one stockroom sign-in and nothing else.
    for (const token of [await readSessionToken(), await readStockroomToken()]) if (token) await signOut(null, token);
    await clearSessionCookie();
    // The server decides how long it lasts (5 minutes without a tap); the cookie outlives that so the phone stays on /stockroom.
    await setStockroomCookie(result.token, new Date(Date.now() + PIN_SESSION_TTL_MS));
    if (cookieToken) await setPosTabletCookie(cookieToken);
    const view = await viewFor({ actor: { personId: result.personId, orgId: result.phone.orgId }, sessionId: result.sessionId, storeId: result.phone.storeId, phone: result.phone });
    return { ok: true, view };
  } catch (err) {
    const waitSeconds = err instanceof AuthenticationError ? err.waitSeconds : undefined;
    return { ok: false, message: preSessionMessage(err, SIGN_IN_POLICY), ...(waitSeconds !== undefined ? { waitSeconds } : {}) };
  }
}

/** A tap: the 5 minutes start again. False = ask for the PIN. */
export async function stockroomTouchAction(): Promise<boolean> {
  return touchStockroomSession(null, { sessionToken: await readStockroomToken(), pairingCookie: await readPosTabletToken() });
}

export async function stockroomPutAwayAction(input: { requestId: string; roomId: string; lines: { itemId: string; quantity: string }[]; answer: 'more_to_come' | null }): Promise<PutAwayReply> {
  const session = await stockroomSession();
  if (!session) return { ok: false, locked: true };
  try {
    const lines = Array.isArray(input.lines) ? input.lines.map((l) => ({ itemId: String(l.itemId), quantity: String(l.quantity) })) : [];
    if (![input.requestId, input.roomId, ...lines.map((l) => l.itemId)].every((v) => UUID.test(String(v)))) {
      throw refuse('stockroomPutAway: an id is not an id', 'Pick a room and an item, then try again.');
    }
    const answer = input.answer === 'more_to_come' ? input.answer : null;
    const done = await withOrgPrincipal(session.actor.orgId, (tx) => putAway(tx, session.actor, { requestId: input.requestId, storeId: session.storeId, roomId: input.roomId, lines, answer }));
    await stockroomTouchAction();
    return { ok: true, lines: done.lines, view: await viewFor(session) };
  } catch (err) {
    return { ok: false, message: errorMessage(err) };
  }
}

export type OutReply =
  | { readonly ok: true; readonly done: string; readonly view: StockroomView }
  | { readonly ok: false; readonly locked: true }
  | { readonly ok: false; readonly locked?: false; readonly message: string };

export interface OutAsk {
  requestId: string;
  roomId: string;
  reason: 'move' | 'used' | 'waste' | 'return';
  lines: { itemId: string; quantity: string }[];
  toRoomId?: string;
  wastageReason?: string;
  supplierId?: string;
  deliveryId?: string;
  why?: string;
}

function outMessage(err: unknown): string {
  return /storage room; only an operating room/.test(pgMessageOf(err)) ? 'Move it to the kitchen first.' : errorMessage(err);
}

export async function stockroomOutAction(input: OutAsk): Promise<OutReply> {
  const session = await stockroomSession();
  if (!session) return { ok: false, locked: true };
  try {
    const lines = Array.isArray(input.lines) ? input.lines.map((l) => ({ itemId: String(l.itemId), quantity: String(l.quantity) })) : [];
    const base = { requestId: String(input.requestId), storeId: session.storeId, roomId: String(input.roomId), lines };
    const ids = [base.requestId, base.roomId, ...lines.map((l) => l.itemId)];
    let ask: TakeOutInput;
    if (input.reason === 'move') {
      ask = { ...base, reason: 'move', toRoomId: String(input.toRoomId ?? '') };
      if (!UUID.test(ask.toRoomId)) throw refuse('stockroomOut: no destination', 'Pick a room to move them to.');
    } else if (input.reason === 'waste') {
      ask = { ...base, reason: 'waste', wastageReason: String(input.wastageReason ?? '') };
    } else if (input.reason === 'return') {
      ask = { ...base, reason: 'return', supplierId: String(input.supplierId ?? ''), deliveryId: String(input.deliveryId ?? ''), why: String(input.why ?? '') };
      if (!UUID.test(ask.supplierId) || !UUID.test(ask.deliveryId)) throw refuse('stockroomOut: no delivery', 'Pick the supplier and the delivery.');
    } else {
      ask = { ...base, reason: 'used' };
      if (input.reason !== 'used') throw refuse('stockroomOut: no reason', 'Pick what the goods are for.');
    }
    if (!ids.every((v) => UUID.test(v))) throw refuse('stockroomOut: an id is not an id', 'Pick a room and an item, then try again.');
    const done = await withOrgPrincipal(session.actor.orgId, (tx) => takeOut(tx, session.actor, ask));
    await stockroomTouchAction();
    return { ok: true, done: done.done, view: await viewFor(session) };
  } catch (err) {
    return { ok: false, message: outMessage(err) };
  }
}

export async function stockroomSignOutAction(): Promise<void> {
  const token = await readStockroomToken();
  if (token) await signOut(null, token);
  await clearStockroomCookie();
}

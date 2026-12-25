/**
 * T-787 - a dine-in table with a pending order cannot be paid or voided. What the till knows of it, and the question it asks the server at the moment of Finish and Void:
 * the sale is saved and its receipt printed on the tablet BEFORE the server sees it, so the stop has to come first.
 */
import { pendingOrdersSentence, type PendingOrders } from '@shareat/domain/pos/rules-leaf';
import type { ProjectedSession } from './project';

export const PENDING_UNCHECKED_NOTE = "The kitchen can't be checked right now. Make sure everything was served.";
/** How long Finish and Void wait for the answer before the till goes on as offline. A protocol wait, not a setting. */
export const PENDING_CHECK_MS = 4000;

/** The server's list, plus the lines this tablet shows as not served (one still being sent is already `queued`). An extra-heads line has no Served or Cancel: its package line holds. */
export function pendingOnTill(session: ProjectedSession): PendingOrders {
  const lines = new Map((session.waiting?.lines ?? []).map((l) => [l.id, l]));
  for (const l of session.lines) {
    if (!l.extraHeads && !l.cancelled && l.kitchenStatus === 'queued' && l.qty - (l.servedQty ?? 0) > 0) lines.set(l.id, { id: l.id, name: l.name });
  }
  return { lines: [...lines.values()], phoneOrders: session.waiting?.phoneOrders ?? 0 };
}

export type PendingCheck = { kind: 'clear' } | { kind: 'stopped'; sentence: string } | { kind: 'unreachable' };

/** Only a list of pending orders stops. Anything else (no answer in time, a refusal, a fault, a broken body) is `unreachable`: the till goes on as if offline. */
export async function checkPendingOrders(o: { storeId: string; sessionId: string; fetch: typeof fetch; timeoutMs?: number }): Promise<PendingCheck> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<PendingCheck>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve({ kind: 'unreachable' });
    }, o.timeoutMs ?? PENDING_CHECK_MS);
  });
  const ask = async (): Promise<PendingCheck> => {
    const res = await o.fetch(`/api/pos/session/${o.sessionId}?storeId=${encodeURIComponent(o.storeId)}`, { credentials: 'same-origin', cache: 'no-store', signal: abort.signal });
    if (!res.ok) return { kind: 'unreachable' };
    const body = (await res.json()) as { pending?: PendingOrders };
    const sentence = body.pending ? pendingOrdersSentence(body.pending) : null;
    return sentence ? { kind: 'stopped', sentence } : { kind: 'clear' };
  };
  try {
    return await Promise.race([
      ask().catch((err: unknown): PendingCheck => {
        console.error('[pos] could not check the pending orders', err);
        return { kind: 'unreachable' };
      }),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

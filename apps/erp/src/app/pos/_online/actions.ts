/**
 * T-778 WO-7a - the till's calls to `/api/pos/online/*` and the list poller. Nothing here is stored or logged: the rows carry the diner's name, phone and address.
 */
import { newDeviceId } from '../_orders/ids';
import { createPollGuard } from '../_lobby/logic';
import { fetchWithTimeout } from '../_shell/poll-gate';
import { ONLINE_NOT_LOADED, type OnlineActionName, type OnlineOrder } from './online-state';

export const ONLINE_DROPPED = 'The connection dropped. Check the order before trying again.';

const DOORS: Record<Exclude<OnlineActionName, 'handOver' | 'pay'> | 'handed', string> = {
  accept: 'accept', reject: 'reject', cancel: 'reject', confirm: 'confirm-payment', takeBack: 'unconfirm-payment', ready: 'ready', out: 'out-for-delivery', handed: 'handed',
};

type Answer = { ok: true } | { ok: false; error: string };

async function refusalOf(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' && body.error !== '' ? body.error : fallback;
}

export async function sendOnline(action: keyof typeof DOORS, fields: { orderId: string } & Record<string, unknown>, f: typeof fetch = fetch): Promise<Answer> {
  try {
    const res = await fetchWithTimeout(f)(`/api/pos/online/${DOORS[action]}`, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...fields, requestId: newDeviceId() }),
    });
    return res.ok ? { ok: true } : { ok: false, error: await refusalOf(res, ONLINE_DROPPED) };
  } catch {
    return { ok: false, error: ONLINE_DROPPED };
  }
}

export type ListAnswer = { ok: true; orders: OnlineOrder[] } | { ok: false; error: string };

export async function fetchOnlineList(f: typeof fetch = fetch): Promise<ListAnswer> {
  try {
    const res = await fetchWithTimeout(f)('/api/pos/online/list', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return { ok: false, error: await refusalOf(res, ONLINE_NOT_LOADED) };
    const body = (await res.json()) as { orders?: unknown };
    return Array.isArray(body.orders) ? { ok: true, orders: body.orders as OnlineOrder[] } : { ok: false, error: ONLINE_NOT_LOADED };
  } catch {
    return { ok: false, error: ONLINE_NOT_LOADED };
  }
}

/** One list request at a time; a call made while one runs is run once after it. */
export function createOnlinePoller(deps: { list: () => Promise<ListAnswer>; apply: (a: ListAnswer) => void; canRun: () => boolean }) {
  const guard = createPollGuard();
  const poll = async (): Promise<void> => {
    if (!deps.canRun()) return;
    const seq = guard.begin();
    if (seq === null) return;
    try {
      const answer = await deps.list();
      if (guard.accept(seq)) deps.apply(answer);
    } finally {
      if (guard.end()) void poll();
    }
  };
  return { poll };
}

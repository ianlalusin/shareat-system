/** T-734 S3 - the browser side of /api/diner/member/*. Every call is same-origin, sends the cookies, and returns a plain sentence on failure (the server's own refusal text). */

export interface MemberCode {
  redemptionId: string;
  rewardName: string;
  pointsCost: number;
  status: 'held' | 'applied';
  code: string;
  expiresAt: string;
}
export interface MemberReward {
  id: string;
  name: string;
  description: string | null;
  pointsCost: number;
  kind: 'fixed' | 'percent';
  value: string;
  missing: number;
}
export interface MemberCardView {
  name: string;
  balance: number;
  held: number;
  available: number;
  history: { kind: string; points: number; at: string; reason: string | null }[];
  codes: MemberCode[];
  table: null | { storeId: string; link: 'none' | 'mine_by_diner' | 'mine_by_cashier' | 'other'; loyaltyOn: boolean };
  rewards: MemberReward[];
}

export type Reply<T> = { ok: true; value: T } | { ok: false; status: number; reason: string };

const SOMETHING = 'Something went wrong. Please try again, or ask your server.';

async function call<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<Reply<T>> {
  try {
    const res = await fetch(`/api/diner/member/${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && j && j.ok === true) return { ok: true, value: j as T };
    return { ok: false, status: res.status, reason: j && typeof j.error === 'string' ? j.error : SOMETHING };
  } catch {
    return { ok: false, status: 0, reason: 'No connection. Please try again.' };
  }
}

export const memberApi = {
  consent: () => call<{ version: string; text: string }>('consent', 'GET'),
  signUp: (b: { phone: string; cardCode: string; name: string; password: string; email: string; birthday: string; consent: boolean; consentVersion: string }) => call<object>('sign-up', 'POST', b),
  signIn: (b: { phone: string; password: string }) => call<{ mustChange: boolean }>('sign-in', 'POST', b),
  setPassword: (currentPassword: string, newPassword: string) => call<object>('password', 'POST', { currentPassword, newPassword }),
  signOut: () => call<object>('sign-out', 'POST', {}),
  card: () => call<{ card: MemberCardView }>('card', 'GET'),
  link: () => call<object>('link', 'POST', {}),
  getCode: (rewardId: string) => call<{ code: string; expiresAt: string }>('code', 'POST', { rewardId }),
  cancelCode: (redemptionId: string) => call<object>('code/cancel', 'POST', { redemptionId }),
};

/** "3 minutes", "1 hour 5 minutes", "a moment": how long a code still lasts. */
export function untilText(iso: string, now: number): string {
  const secs = Math.floor((new Date(iso).getTime() - now) / 1000);
  if (secs <= 0) return 'a moment';
  const m = Math.ceil(secs / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${h} hour${h === 1 ? '' : 's'}${r ? ` ${r} minute${r === 1 ? '' : 's'}` : ''}`;
}

export const rewardValueText = (r: Pick<MemberReward, 'kind' | 'value'>): string => (r.kind === 'percent' ? `${Number(r.value)}% off` : `₱${Number(r.value).toLocaleString('en-PH', { maximumFractionDigits: 2 })} off`);

const KIND_WORDS: Record<string, string> = {
  earn: 'Points earned', redeem: 'Reward used', reverse_earn: 'Points taken back', return_redeem: 'Reward points returned', adjust: 'Adjusted by a manager',
  transfer_in: 'Points received', transfer_out: 'Points sent', v1_opening: 'Points from your old card', v1_sync: 'Points from your old card',
};
export const historyWords = (kind: string): string => KIND_WORDS[kind] ?? 'Points change';

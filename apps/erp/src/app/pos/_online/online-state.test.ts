/** T-778 WO-7a - the pure rules of the till's Online tab. MUTANT INDEX: filled Accept on every row; Hand over on an unconfirmed wallet order; badge counting accepted orders; poll while offline. */
import { describe, expect, it } from 'vitest';
import {
  actionsFor, ageText, filledAcceptId, groupOf, headline, newToAct, ONLINE_NEEDS_INTERNET, ONLINE_NOT_PAIRED, ordersIn, onlineShown, shouldPoll, toActCount,
  walletOffNote, type ActionContext, type OnlineButton, type OnlineOrder, payRequestStep } from './online-state';

const order = (over: Partial<OnlineOrder> = {}): OnlineOrder => ({
  orderId: 'a', status: 'placed', fulfilment: 'pickup', payMethod: 'cod', name: 'Sample Diner', phone: '0900 000 0000', address: null, addressNotes: null, notes: null,
  lines: [], total: '100.00', sessionId: null, paymentConfirmed: false, paid: false, tableVoided: false, tenderId: null, createdAtMs: 1_000, ...over,
});
const ctx: ActionContext = { online: true, paired: true, filledId: null };
const all = (o: OnlineOrder, c: ActionContext = ctx) => {
  const a = actionsFor(o, c);
  return [...a.row, ...a.more];
};
const names = (b: OnlineButton[]) => b.map((x) => x.action);
const find = (o: OnlineOrder, action: string, c: ActionContext = ctx) => all(o, c).find((b) => b.action === action);

describe('groups and order', () => {
  it('puts every status in its pill', () => {
    expect((['awaiting_payment', 'placed', 'expired', 'accepted', 'ready', 'out_for_delivery', 'completed'] as const).map(groupOf)).toEqual(
      ['waiting', 'waiting', 'waiting', 'preparing', 'ready', 'ready', null],
    );
  });
  it('lists the oldest first, ties by id', () => {
    const list = [order({ orderId: 'c', createdAtMs: 3 }), order({ orderId: 'b', createdAtMs: 1 }), order({ orderId: 'a', createdAtMs: 1 })];
    expect(ordersIn(list, 'waiting').map((o) => o.orderId)).toEqual(['a', 'b', 'c']);
  });
});

describe('one filled Accept', () => {
  const list = [
    order({ orderId: 'unpaid', status: 'awaiting_payment', payMethod: 'wallet', createdAtMs: 1 }),
    order({ orderId: 'first', createdAtMs: 2 }),
    order({ orderId: 'second', createdAtMs: 3 }),
  ];
  it('is the oldest order that can be accepted', () => {
    expect(filledAcceptId(list)).toBe('first');
    const filled = list.flatMap((o) => all(o, { ...ctx, filledId: filledAcceptId(list) }).filter((b) => b.filled).map(() => o.orderId));
    expect(filled).toEqual(['first']);
  });
  it('every order that can be accepted still offers Accept', () => {
    expect(names(all(list[2]!))).toEqual(['accept', 'reject']);
  });
});

describe('what a row offers', () => {
  it('an unpaid wallet order: Confirm and Reject, no Accept', () => {
    expect(names(all(order({ status: 'awaiting_payment', payMethod: 'wallet' })))).toEqual(['confirm', 'reject']);
  });
  it('a confirmed one waiting: Take back is in the more menu and Reject is blocked', () => {
    const o = order({ payMethod: 'wallet', paymentConfirmed: true });
    expect(actionsFor(o, ctx).more.map((b) => b.action)).toEqual(['takeBack']);
    expect(find(o, 'reject')!.blocked).toMatch(/Take it back first/);
  });
  it('an expired order: Confirm only', () => {
    expect(names(all(order({ status: 'expired', payMethod: 'wallet' })))).toEqual(['confirm']);
  });
  it('accepted pickup: Hand over, Ready, Cancel; delivery also goes out', () => {
    expect(names(all(order({ status: 'accepted', sessionId: 's' })))).toEqual(['handOver', 'ready', 'cancel']);
    expect(names(all(order({ status: 'accepted', sessionId: 's', fulfilment: 'delivery' })))).toEqual(['handOver', 'ready', 'cancel', 'out']);
  });
  it('ready delivery: Hand over, Send out, Cancel; out for delivery: Hand over, Cancel', () => {
    expect(names(all(order({ status: 'ready', fulfilment: 'delivery' })))).toEqual(['handOver', 'out', 'cancel']);
    expect(names(all(order({ status: 'out_for_delivery', fulfilment: 'delivery' })))).toEqual(['handOver', 'cancel']);
  });
  it('Hand over is blocked on an unconfirmed wallet order, with the reason', () => {
    const o = order({ status: 'accepted', payMethod: 'wallet' });
    expect(find(o, 'handOver')!.blocked).toBe('Confirm the wallet payment first.');
    expect(names(all(o))).toContain('confirm');
    expect(find(order({ status: 'accepted', payMethod: 'wallet', paymentConfirmed: true }), 'handOver')!.blocked).toBeNull();
  });
  it('a sold order: Hand over stays, Cancel and Take back are gone', () => {
    expect(names(all(order({ status: 'accepted', payMethod: 'wallet', paymentConfirmed: true, paid: true })))).toEqual(['handOver', 'ready']);
  });
  it('a voided table: only Take back and Cancel', () => {
    const o = order({ status: 'accepted', payMethod: 'wallet', paymentConfirmed: true, tableVoided: true });
    expect(names(all(o))).toEqual(['takeBack', 'cancel']);
    expect(find(o, 'cancel')!.blocked).toBeNull();
    expect(names(all(order({ status: 'accepted', tableVoided: true })))).toEqual(['cancel']);
  });
  it('offline or off the store tablet blocks everything, with why', () => {
    const o = order({ status: 'accepted', fulfilment: 'delivery' });
    expect(all(o, { ...ctx, online: false }).every((b) => b.blocked === ONLINE_NEEDS_INTERNET)).toBe(true);
    expect(all(o, { ...ctx, paired: false }).every((b) => b.blocked === ONLINE_NOT_PAIRED)).toBe(true);
  });
  it('every label is one or two words', () => {
    const rows = [order(), order({ status: 'awaiting_payment', payMethod: 'wallet' }), order({ status: 'accepted', fulfilment: 'delivery', payMethod: 'wallet', paymentConfirmed: true })];
    for (const b of rows.flatMap((o) => all(o))) expect(b.label.split(' ').length).toBeLessThanOrEqual(2);
  });
});

describe('badge and alert', () => {
  const list = [order({ orderId: 'w', status: 'awaiting_payment' }), order({ orderId: 'p' }), order({ orderId: 'x', status: 'expired' }), order({ orderId: 'acc', status: 'accepted' }), order({ orderId: 'r', status: 'ready' })];
  it('counts only orders still to accept', () => {
    expect(toActCount(list)).toBe(2);
  });
  it('the first list is silent; a new one to accept is not', () => {
    expect(newToAct(null, list)).toEqual([]);
    expect(newToAct(new Set(['w']), list)).toEqual(['p']);
    expect(newToAct(new Set(['w', 'p']), list)).toEqual([]);
  });
});

describe('words', () => {
  it('a blanked old order reads "Old order"', () => {
    expect(headline(order({ name: null }))).toBe('Old order');
    expect(headline(order({ name: '  ' }))).toBe('Old order');
  });
  it('ages in minutes, then hours', () => {
    expect([ageText(1_000, 1_000), ageText(0, 12 * 60_000 + 59_000), ageText(0, 65 * 60_000), ageText(10, 0)]).toEqual(['0 min', '12 min', '1 h 5 min', '0 min']);
  });
  it('says when the confirmed wallet is switched off', () => {
    const o = order({ payMethod: 'wallet', paymentConfirmed: true, tenderId: 'g' });
    expect(walletOffNote(o, ['g'])).toBeNull();
    expect(walletOffNote(o, null)).toBeNull();
    expect(walletOffNote(o, ['other'])).toMatch(/switched off/);
  });
});

describe('when to show and poll', () => {
  const idle = { orders: [] as OnlineOrder[], loaded: false };
  it('shows with ordering on, or while an order is open', () => {
    expect(onlineShown(undefined, idle)).toBe(false);
    expect(onlineShown({ on: true, open: false }, idle)).toBe(true);
    expect(onlineShown({ on: false, open: true }, idle)).toBe(true);
    expect(onlineShown({ on: false, open: true }, { orders: [], loaded: true })).toBe(false);
    expect(onlineShown({ on: false, open: false }, { orders: [order()], loaded: true })).toBe(true);
  });
  const yes = { paired: true, online: true, offlineActor: false, recordSale: true, shown: true };
  it.each(Object.keys(yes))('does not poll when %s is wrong', (key) => {
    expect(shouldPoll(yes)).toBe(true);
    expect(shouldPoll({ ...yes, [key]: key === 'offlineActor' })).toBe(false);
  });
});

describe('the Pay request from Hand over', () => {
  const at = { loaded: true, listed: true, paid: false, busy: false };
  it('waits until the table is listed and its lines are loaded', () => {
    expect(payRequestStep({ ...at, loaded: false })).toBe('wait');
    expect(payRequestStep({ ...at, listed: false })).toBe('wait');
  });
  it('opens Pay', () => expect(payRequestStep(at)).toBe('open'));
  it('is dropped once something is open, loaded or not', () => {
    expect(payRequestStep({ ...at, busy: true })).toBe('drop');
    expect(payRequestStep({ ...at, loaded: false, busy: true })).toBe('drop');
  });
  it('is dropped for a table already paid', () => expect(payRequestStep({ ...at, paid: true })).toBe('drop'));
});

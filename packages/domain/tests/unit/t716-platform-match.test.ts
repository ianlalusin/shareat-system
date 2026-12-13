import { describe, expect, it } from 'vitest';
import { matchWastagesToPlatformLines, type PlatformLine } from '../../src/wastage/platform-match';
import { normaliseOrderRef } from '../../src/settlement-intake/order-ref';

/**
 * T-716 (audit fix) - a payout file proves a wastage paid PER ORDER, never by day totals. Pure: lines in the staged cost sign (platform pays = negative, takes back = positive).
 */
const pay = (amount: string, orderRef: string | null = null): PlatformLine => ({ kind: 'compensation', amount: `-${amount}`, orderRef });
const fpPay = (amount: string, orderRef: string | null = null): PlatformLine => ({ kind: 'cancelled_order', amount: `-${amount}`, orderRef });
const back = (amount: string, orderRef: string | null = null): PlatformLine => ({ kind: 'chargeback', amount, orderRef });
const w = (id: string, amount: string, orderRef: string | null = null) => ({ id, amount, orderRef });
const resolved = (ws: ReturnType<typeof w>[], lines: PlatformLine[], spent: ReturnType<typeof w>[] = []) => matchWastagesToPlatformLines(ws, lines, spent).map((m) => [m.id, m.resolves, m.basis]);

describe('T-716 normaliseOrderRef', () => {
  it('trims, drops inner spaces, upper-cases; empty or over 40 is no reference [kills: case-sensitive compare; a 200-character ref reaching the table]', () => {
    expect(normaliseOrderRef('  gf-746 ')).toBe('GF-746');
    expect(normaliseOrderRef('gf - 746')).toBe('GF-746');
    expect(normaliseOrderRef('   ')).toBeNull();
    expect(normaliseOrderRef(null)).toBeNull();
    expect(normaliseOrderRef('X'.repeat(41))).toBeNull();
    expect(normaliseOrderRef('X'.repeat(40))).toBe('X'.repeat(40));
  });
});

describe('T-716 a wastage WITH an order reference', () => {
  it('resolves on an exact (normalised) match whose compensation covers it [kills: no match; case-sensitive match]', () => {
    expect(resolved([w('a', '130.50', ' gf-746 ')], [pay('130.50', 'GF-746')])).toEqual([['a', true, 'order']]);
    expect(resolved([w('a', '100.00', 'GF-746')], [pay('130.50', 'GF-746')])).toEqual([['a', true, 'order']]);
  });

  it('stays open when the order is not in the file, even if the day has plenty of compensation under other orders [kills: the day-sum rule]', () => {
    expect(resolved([w('a', '45.00', 'GF-111')], [pay('500.00', 'GF-746')])).toEqual([['a', false, null]]);
  });

  it('stays open when a chargeback of the same order nets it below the wastage; a chargeback of ANOTHER order does not [kills: ignoring chargebacks; netting across orders]', () => {
    expect(resolved([w('a', '130.50', 'GF-746')], [pay('130.50', 'GF-746'), back('45.00', 'GF-746')])).toEqual([['a', false, null]]);
    expect(resolved([w('a', '130.50', 'GF-746')], [pay('130.50', 'GF-746'), back('45.00', 'GF-999')])).toEqual([['a', true, 'order']]);
  });

  it('stays open when the order is paid in part, and the explanation carries the figures [kills: partial pay resolved]', () => {
    const [m] = matchWastagesToPlatformLines([w('a', '130.50', 'GF-746')], [pay('100.00', 'GF-746')]);
    expect(m!.resolves).toBe(false);
    expect(m!.explanation).toContain('100.00');
    expect(m!.explanation).toContain('130.50');
  });

  it('two wastages of one order share its pay: the second is not paid twice [kills: spending one order twice]', () => {
    expect(resolved([w('a', '60.00', 'GF-746'), w('b', '60.00', 'GF-746')], [pay('100.00', 'GF-746')])).toEqual([['a', true, 'order'], ['b', false, null]]);
    // a wastage of the same settlement resolved earlier already used it (a late wastage)
    expect(resolved([w('b', '60.00', 'GF-746')], [pay('100.00', 'GF-746')], [w('a', '60.00', 'GF-746')])).toEqual([['b', false, null]]);
  });

  it('Foodpanda: a cancelled-order line pays only the order it names [kills: a Foodpanda line matched by day]', () => {
    expect(resolved([w('a', '300.00', 'ABCD-1234')], [fpPay('359.36', 'ABCD-1234')])).toEqual([['a', true, 'order']]);
    expect(resolved([w('a', '300.00', 'OTHER-1')], [fpPay('359.36', 'ABCD-1234')])).toEqual([['a', false, null]]);
  });
});

describe('T-716 a wastage WITHOUT an order reference: only the single exact case', () => {
  it('one wastage, one compensation, no chargeback, equal to the cent: resolves [kills: the exact case never firing]', () => {
    expect(resolved([w('a', '130.50')], [pay('130.50', 'GF-746')])).toEqual([['a', true, 'day']]);
    expect(resolved([w('a', '130.50')], [pay('130.50')])).toEqual([['a', true, 'day']]);
  });

  it('two open wastages on the day: neither resolves, even when one equals the compensation [kills: the sum rule; first-fit]', () => {
    expect(resolved([w('a', '130.50'), w('b', '20.00')], [pay('130.50')])).toEqual([['a', false, null], ['b', false, null]]);
  });

  it('a chargeback line that day (any order) stops it: Grab +130.50 with -45.00 stays open [kills: ignoring a same-day chargeback]', () => {
    expect(resolved([w('a', '130.50')], [pay('130.50', 'GF-746'), back('45.00', 'GF-217')])).toEqual([['a', false, null]]);
    expect(resolved([w('a', '85.50')], [pay('130.50', 'GF-746'), back('45.00')])).toEqual([['a', false, null]]);
  });

  it('unequal amounts or two compensation lines stay open [kills: >= instead of ==; any one of several lines]', () => {
    expect(resolved([w('a', '100.00')], [pay('130.50')])).toEqual([['a', false, null]]);
    expect(resolved([w('a', '150.00')], [pay('130.50')])).toEqual([['a', false, null]]);
    expect(resolved([w('a', '130.50')], [pay('130.50', 'GF-1'), pay('130.50', 'GF-2')])).toEqual([['a', false, null]]);
  });

  it('Foodpanda cancelled-order pay NEVER resolves a ref-less wastage: its Y-order is not an item removal [kills: Foodpanda Cancelled Orders (Wastage) covering an unrelated wastage]', () => {
    const [m] = matchWastagesToPlatformLines([w('a', '359.36')], [fpPay('359.36', 'ABCD-1234')]);
    expect(m!.resolves).toBe(false);
    expect(m!.explanation).toContain('order number');
  });

  it('no lines at all resolve nothing [kills: an empty file matching]', () => {
    expect(resolved([w('a', '10.00'), w('b', '20.00', 'X1')], [])).toEqual([['a', false, null], ['b', false, null]]);
  });
});

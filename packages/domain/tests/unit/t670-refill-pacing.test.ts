import { describe, expect, it } from 'vitest';
import { firstServingWarning, foldRefillPacing, meatWarnings, type RefillPacing } from '../../src/pos/refill-pacing';
import { getRefillTimings } from '../../src/pos/refill-timings';

/**
 * T-670 S3 - pacing WARNINGS at the POS, fixed clocks. Ian, 1 Dec 2026: "Warn staff, let them send." v1 customer app: 60 s after a meat's last serve, blocked while
 * its refill is still in the kitchen (max 10 min), no refills until the first serving is served (max 20 min). Here they only warn.
 */
const T = { cooldownSeconds: 60, stillInKitchenMinutes: 10, firstServingMinutes: 20 };
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const S = 1000;
const MIN = 60_000;
const pacing = (o: { pkgAdded?: string | null; pkgServed?: string | null; served?: string | null; kitchen?: string | null } = {}): RefillPacing => ({
  packageAddedAt: o.pkgAdded === undefined ? ago(30 * MIN) : o.pkgAdded,
  packageServedAt: o.pkgServed === undefined ? ago(25 * MIN) : o.pkgServed,
  meats: { pork: { lastServedAt: o.served ?? null, inKitchenSince: o.kitchen ?? null } },
});

describe('T-670 S3 - cooldown after a serve: "Pork was served 40 s ago"', () => {
  it('within the cooldown it warns with the age', () => {
    expect(meatWarnings('Pork', pacing({ served: ago(40 * S) }), 'pork', T, NOW)).toEqual(['Pork was served 40 s ago']);
  });
  it('at the cooldown it has expired (60 s is no longer early)', () => {
    expect(meatWarnings('Pork', pacing({ served: ago(60 * S) }), 'pork', T, NOW)).toEqual([]);
    expect(meatWarnings('Pork', pacing({ served: ago(59 * S) }), 'pork', T, NOW)).toHaveLength(1);
  });
  it('the cooldown is the store timing, not a number in the code', () => {
    expect(meatWarnings('Pork', pacing({ served: ago(90 * S) }), 'pork', { ...T, cooldownSeconds: 120 }, NOW)).toEqual(['Pork was served 1 min ago']);
    expect(meatWarnings('Pork', pacing({ served: ago(40 * S) }), 'pork', { ...T, cooldownSeconds: 30 }, NOW)).toEqual([]);
  });
});

describe('T-670 S3 - still in the kitchen: "Pork is still in the kitchen (6 min)"', () => {
  it('while its last refill waits it warns with the minutes', () => {
    expect(meatWarnings('Pork', pacing({ kitchen: ago(6 * MIN + 5 * S) }), 'pork', T, NOW)).toEqual(['Pork is still in the kitchen (6 min)']);
  });
  it('after the window (10 min) the kitchen is no longer a reason to wait', () => {
    expect(meatWarnings('Pork', pacing({ kitchen: ago(10 * MIN) }), 'pork', T, NOW)).toEqual([]);
    expect(meatWarnings('Pork', pacing({ kitchen: ago(9 * MIN + 59 * S) }), 'pork', T, NOW)).toHaveLength(1);
  });
  it('it is shown in preference to the cooldown (one line per meat)', () => {
    expect(meatWarnings('Pork', pacing({ kitchen: ago(2 * MIN), served: ago(30 * S) }), 'pork', T, NOW)).toEqual(['Pork is still in the kitchen (2 min)']);
  });
});

describe('T-670 S3 - first serving not out yet: "First serving not out yet (12 min)"', () => {
  it('while the package has not been served, within the window, it warns', () => {
    expect(firstServingWarning(pacing({ pkgAdded: ago(12 * MIN), pkgServed: null }), T, NOW)).toBe('First serving not out yet (12 min)');
  });
  it('after the window (20 min) it expires', () => {
    expect(firstServingWarning(pacing({ pkgAdded: ago(20 * MIN), pkgServed: null }), T, NOW)).toBeNull();
    expect(firstServingWarning(pacing({ pkgAdded: ago(19 * MIN + 59 * S), pkgServed: null }), T, NOW)).not.toBeNull();
  });
  it('once the first serving is served there is nothing to warn about', () => {
    expect(firstServingWarning(pacing({ pkgAdded: ago(5 * MIN), pkgServed: ago(1 * MIN) }), T, NOW)).toBeNull();
  });
  it('a table with no pacing facts warns about nothing', () => {
    expect(firstServingWarning(undefined, T, NOW)).toBeNull();
    expect(meatWarnings('Pork', undefined, 'pork', T, NOW)).toEqual([]);
    expect(meatWarnings('Brisket', pacing({ served: ago(10 * S) }), 'brisket', T, NOW)).toEqual([]); // another meat: no facts
  });
});

describe('T-670 S3 - the facts come from the lines', () => {
  const row = (o: Partial<Parameters<typeof foldRefillPacing>[0][number]>) => ({ sessionId: 's1', kind: 'refill', menuItemId: 'pork', qty: 1, servedQty: 0, cancelledQty: 0, addedAtDevice: ago(5 * MIN), servedAtDevice: null, ...o });
  it('the last serve and the oldest refill still waiting, per meat; the first package send and serve', () => {
    const out = foldRefillPacing([
      row({ kind: 'package', menuItemId: 'pkg', qty: 2, servedQty: 2, addedAtDevice: ago(30 * MIN), servedAtDevice: ago(25 * MIN) }),
      row({ servedQty: 1, addedAtDevice: ago(20 * MIN), servedAtDevice: ago(18 * MIN) }),
      row({ servedQty: 1, addedAtDevice: ago(9 * MIN), servedAtDevice: ago(7 * MIN) }),
      row({ addedAtDevice: ago(4 * MIN) }),
      row({ addedAtDevice: ago(3 * MIN) }),
    ]).get('s1')!;
    expect(out.packageAddedAt).toBe(ago(30 * MIN));
    expect(out.packageServedAt).toBe(ago(25 * MIN));
    expect(out.meats.pork).toEqual({ lastServedAt: ago(7 * MIN), inKitchenSince: ago(4 * MIN) });
  });
  it('a cancelled refill, or one fully served, is not "in the kitchen"', () => {
    const out = foldRefillPacing([row({ cancelledQty: 1 }), row({ servedQty: 1, servedAtDevice: ago(2 * MIN) })]).get('s1')!;
    expect(out.meats.pork).toEqual({ lastServedAt: ago(2 * MIN), inKitchenSince: null });
  });
});

describe('T-670 S3 - the store timings come through ONE function (T-669 swaps its source)', () => {
  it('defaults until T-669 S2 lands: 60 s, 10 min, 20 min', async () => {
    expect(await getRefillTimings({} as never, 'org', 'store', new Date())).toEqual(T);
  });
});

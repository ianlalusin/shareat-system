import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GUEST_COUNT_TARGET_SECONDS,
  scoreGuestConfirmations,
  scoreKitchenPrep,
  type GuestConfirmFact,
  type KitchenPrepFact,
} from '../../src/pos/service-speed';

const T0 = Date.parse('2026-12-30T10:00:00.000Z');
const sec = (n: number) => new Date(T0 + n * 1000).toISOString();
const min = (n: number) => new Date(T0 + n * 60_000).toISOString();

const guestRow = (over: Partial<GuestConfirmFact>): GuestConfirmFact => ({
  mode: 'dine_in',
  status: 'paid',
  openedAtDevice: sec(0),
  headsConfirmedAt: sec(120),
  headsConfirmedBy: 'srv-1',
  ...over,
});

const prepRow = (over: Partial<KitchenPrepFact>): KitchenPrepFact => ({
  kitchenStationId: 'grill',
  qty: 2,
  servedQty: 2,
  cancelledQty: 0,
  paidClearedQty: 0,
  addedAtDevice: min(0),
  firstServedAtDevice: min(6),
  servedAtDevice: min(8),
  servedBy: 'cook-1',
  slaMinutes: 10,
  ...over,
});

describe('scoreGuestConfirmations', () => {
  it('scores median, exact boundary (=== target is within), and suppresses small samples', () => {
    const rows = [
      guestRow({ headsConfirmedAt: sec(60), headsConfirmedBy: 'srv-1' }),
      guestRow({ headsConfirmedAt: sec(120), headsConfirmedBy: 'srv-1' }),
      guestRow({ headsConfirmedAt: sec(300), headsConfirmedBy: 'srv-1' }), // exactly 5m = on target
      guestRow({ headsConfirmedAt: sec(301), headsConfirmedBy: 'srv-1' }), // 1s over = miss
      guestRow({ headsConfirmedAt: sec(600), headsConfirmedBy: 'srv-1' }),
      guestRow({ headsConfirmedAt: sec(90), headsConfirmedBy: 'srv-2' }), // n=1 < 5 => suppressed
    ];
    const score = scoreGuestConfirmations(rows);
    expect(DEFAULT_GUEST_COUNT_TARGET_SECONDS).toBe(300);
    expect(score.confirmedCount).toBe(6);
    expect(score.medianSeconds).toBe(210); // avg of 120 and 300
    expect(score.withinTargetPct).toBeCloseTo(4 / 6);
    expect(score.byServer['srv-1']).toEqual({
      confirmedCount: 5,
      medianSeconds: 300,
      withinTargetPct: 3 / 5,
      suppressed: false,
    });
    expect(score.byServer['srv-2']).toEqual({
      confirmedCount: 1,
      medianSeconds: null,
      withinTargetPct: null,
      suppressed: true,
    });
  });

  it('excludes take-out, counts voided, open-unconfirmed, and negative clock skew separately', () => {
    const score = scoreGuestConfirmations([
      guestRow({ mode: 'take_out', headsConfirmedAt: null }),
      guestRow({ status: 'voided', headsConfirmedAt: sec(10) }),
      guestRow({ status: 'open', headsConfirmedAt: null }),
      guestRow({ status: 'paid', headsConfirmedAt: null }), // historical pre-migration row
      guestRow({ headsConfirmedAt: sec(-5) }), // clock skew
      guestRow({ headsConfirmedAt: sec(100) }),
    ]);
    expect(score.confirmedCount).toBe(1);
    expect(score.medianSeconds).toBe(100);
    expect(score.voidedExcluded).toBe(1);
    expect(score.unconfirmedOpenCount).toBe(1);
    expect(score.clockSkewExcluded).toBe(1);
  });
});

describe('scoreKitchenPrep', () => {
  it('excludes paid-cleared, cancelled, and clock-skew lines while counting each', () => {
    const score = scoreKitchenPrep([
      prepRow({ kitchenStationId: null }),
      prepRow({ cancelledQty: 2 }),
      prepRow({ paidClearedQty: 1 }),
      prepRow({ servedAtDevice: min(-2) }),
      prepRow({ servedAtDevice: min(10), slaMinutes: 10 }), // exact boundary = on time
      prepRow({ servedAtDevice: min(11), slaMinutes: 10 }), // late
    ]);
    expect(score.servedLineCount).toBe(2);
    expect(score.lateCount).toBe(1);
    expect(score.onTimePct).toBe(0.5);
    expect(score.medianMinutes).toBe(10.5);
    expect(score.paidClearedExcluded).toBe(1);
    expect(score.cancelledExcluded).toBe(1);
    expect(score.clockSkewExcluded).toBe(1);
  });

  it('groups per station using each station SLA and tracks first-serve median separately', () => {
    const score = scoreKitchenPrep([
      prepRow({ kitchenStationId: 'grill', slaMinutes: 12, firstServedAtDevice: min(4), servedAtDevice: min(11), servedBy: 'u1' }),
      prepRow({ kitchenStationId: 'bar', slaMinutes: 5, firstServedAtDevice: min(6), servedAtDevice: min(6), servedBy: 'u2' }),
    ]);
    expect(score.byStation['grill']?.onTimePct).toBe(1);
    expect(score.byStation['grill']?.firstServeMedianMinutes).toBe(4);
    expect(score.byStation['bar']?.onTimePct).toBe(0);
    expect(score.byStation['bar']?.lateCount).toBe(1);
    expect(score.byMarkedServedBy['u1']?.servedLineCount).toBe(1);
    expect(score.byMarkedServedBy['u2']?.lateCount).toBe(1);
  });
});

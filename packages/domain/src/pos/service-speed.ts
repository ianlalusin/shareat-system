/**
 * Pure, DB-free scoring for POS dine-in service speed:
 *   1. Table guest-count confirmation speed (opened -> first server count).
 *   2. Kitchen order prep speed (added -> last serve, vs each station's own SLA).
 * Negative durations (tablet clock skew) and payment-cleared lines are excluded and COUNTED separately so nothing vanishes silently.
 */
import { authorize, type Actor } from '@shareat/auth';
import { businessDayRange, parseBusinessDate, type BusinessDate } from '@shareat/core/datetime';
import { posV2Repo, type Tx } from '@shareat/db';

export const DEFAULT_GUEST_COUNT_TARGET_SECONDS = 300;
export const DEFAULT_MIN_SAMPLE_SIZE = 5;

export interface GuestConfirmFact {
  readonly mode: 'dine_in' | 'take_out';
  readonly status: 'open' | 'paid' | 'voided';
  readonly openedAtDevice: Date | string;
  readonly headsConfirmedAt: Date | string | null;
  readonly headsConfirmedBy: string | null;
}

export interface GuestConfirmGroupStats {
  readonly confirmedCount: number;
  readonly medianSeconds: number | null;
  readonly withinTargetPct: number | null;
  readonly suppressed: boolean;
}

export interface GuestConfirmScore {
  readonly confirmedCount: number;
  readonly medianSeconds: number | null;
  readonly withinTargetPct: number | null;
  readonly unconfirmedOpenCount: number;
  readonly voidedExcluded: number;
  readonly clockSkewExcluded: number;
  readonly byServer: Readonly<Record<string, GuestConfirmGroupStats>>;
}

export interface KitchenPrepFact {
  readonly kitchenStationId: string | null;
  readonly qty: number;
  readonly servedQty: number;
  readonly cancelledQty: number;
  readonly paidClearedQty: number;
  readonly addedAtDevice: Date | string;
  readonly firstServedAtDevice: Date | string | null;
  readonly servedAtDevice: Date | string | null;
  readonly servedBy: string | null;
  readonly slaMinutes: number;
}

export interface KitchenPrepGroupStats {
  readonly servedLineCount: number;
  readonly medianMinutes: number | null;
  readonly p90Minutes: number | null;
  readonly firstServeMedianMinutes: number | null;
  readonly onTimePct: number | null;
  readonly lateCount: number;
}

export interface KitchenPrepScore extends KitchenPrepGroupStats {
  readonly paidClearedExcluded: number;
  readonly cancelledExcluded: number;
  readonly clockSkewExcluded: number;
  readonly byStation: Readonly<Record<string, KitchenPrepGroupStats>>;
  /** Labelled "Marked served by" in UI — tracks who tapped Serve, not necessarily who cooked. */
  readonly byMarkedServedBy: Readonly<Record<string, KitchenPrepGroupStats>>;
}

const toMs = (d: Date | string): number => (d instanceof Date ? d.getTime() : Date.parse(d));

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0]!;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

const median = (sorted: readonly number[]): number | null => percentile(sorted, 0.5);

function summarizeGuestSeconds(values: number[], targetSeconds: number, minSample: number): GuestConfirmGroupStats {
  const confirmedCount = values.length;
  if (confirmedCount === 0) return { confirmedCount: 0, medianSeconds: null, withinTargetPct: null, suppressed: true };
  const sorted = [...values].sort((a, b) => a - b);
  const within = sorted.filter((s) => s <= targetSeconds).length;
  const suppressed = confirmedCount < minSample;
  return {
    confirmedCount,
    medianSeconds: suppressed ? null : median(sorted),
    withinTargetPct: suppressed ? null : within / confirmedCount,
    suppressed,
  };
}

export function scoreGuestConfirmations(
  rows: readonly GuestConfirmFact[],
  o: { targetSeconds?: number; minSample?: number } = {},
): GuestConfirmScore {
  const targetSeconds = o.targetSeconds ?? DEFAULT_GUEST_COUNT_TARGET_SECONDS;
  const minSample = o.minSample ?? DEFAULT_MIN_SAMPLE_SIZE;

  const all: number[] = [];
  const perServer = new Map<string, number[]>();
  let unconfirmedOpenCount = 0;
  let voidedExcluded = 0;
  let clockSkewExcluded = 0;

  for (const r of rows) {
    if (r.mode !== 'dine_in') continue;
    if (r.status === 'voided') {
      voidedExcluded += 1;
      continue;
    }
    if (r.headsConfirmedAt === null) {
      if (r.status === 'open') unconfirmedOpenCount += 1;
      continue;
    }
    const opened = toMs(r.openedAtDevice);
    const confirmed = toMs(r.headsConfirmedAt);
    if (!Number.isFinite(opened) || !Number.isFinite(confirmed) || confirmed < opened) {
      clockSkewExcluded += 1;
      continue;
    }
    const seconds = (confirmed - opened) / 1000;
    all.push(seconds);
    if (r.headsConfirmedBy) {
      const list = perServer.get(r.headsConfirmedBy) ?? [];
      list.push(seconds);
      perServer.set(r.headsConfirmedBy, list);
    }
  }

  const overallSorted = [...all].sort((a, b) => a - b);
  const withinAll = overallSorted.filter((s) => s <= targetSeconds).length;
  const byServer: Record<string, GuestConfirmGroupStats> = {};
  for (const [personId, list] of perServer) {
    byServer[personId] = summarizeGuestSeconds(list, targetSeconds, minSample);
  }

  return {
    confirmedCount: all.length,
    medianSeconds: median(overallSorted),
    withinTargetPct: all.length === 0 ? null : withinAll / all.length,
    unconfirmedOpenCount,
    voidedExcluded,
    clockSkewExcluded,
    byServer,
  };
}

interface PrepSample {
  prepMinutes: number;
  firstServeMinutes: number | null;
  late: boolean;
}

function summarizePrep(samples: readonly PrepSample[]): KitchenPrepGroupStats {
  const servedLineCount = samples.length;
  if (servedLineCount === 0) {
    return { servedLineCount: 0, medianMinutes: null, p90Minutes: null, firstServeMedianMinutes: null, onTimePct: null, lateCount: 0 };
  }
  const prepSorted = samples.map((s) => s.prepMinutes).sort((a, b) => a - b);
  const firstSorted = samples.map((s) => s.firstServeMinutes).filter((v): v is number => v !== null).sort((a, b) => a - b);
  const lateCount = samples.filter((s) => s.late).length;
  return {
    servedLineCount,
    medianMinutes: median(prepSorted),
    p90Minutes: percentile(prepSorted, 0.9),
    firstServeMedianMinutes: median(firstSorted),
    onTimePct: (servedLineCount - lateCount) / servedLineCount,
    lateCount,
  };
}

export function scoreKitchenPrep(rows: readonly KitchenPrepFact[]): KitchenPrepScore {
  const all: PrepSample[] = [];
  const perStation = new Map<string, PrepSample[]>();
  const perServer = new Map<string, PrepSample[]>();
  let paidClearedExcluded = 0;
  let cancelledExcluded = 0;
  let clockSkewExcluded = 0;

  for (const r of rows) {
    if (r.kitchenStationId === null) continue;
    if (r.cancelledQty >= r.qty) {
      cancelledExcluded += 1;
      continue;
    }
    if (r.paidClearedQty > 0) {
      paidClearedExcluded += 1;
      continue;
    }
    if (r.servedAtDevice === null || r.servedQty <= 0) continue;

    const added = toMs(r.addedAtDevice);
    const served = toMs(r.servedAtDevice);
    if (!Number.isFinite(added) || !Number.isFinite(served) || served < added) {
      clockSkewExcluded += 1;
      continue;
    }

    const prepMinutes = (served - added) / 60_000;
    let firstServeMinutes: number | null = null;
    if (r.firstServedAtDevice !== null) {
      const first = toMs(r.firstServedAtDevice);
      if (Number.isFinite(first) && first >= added && first <= served) {
        firstServeMinutes = (first - added) / 60_000;
      }
    }

    const sample: PrepSample = { prepMinutes, firstServeMinutes, late: prepMinutes > r.slaMinutes };
    all.push(sample);

    const stList = perStation.get(r.kitchenStationId) ?? [];
    stList.push(sample);
    perStation.set(r.kitchenStationId, stList);

    if (r.servedBy) {
      const pList = perServer.get(r.servedBy) ?? [];
      pList.push(sample);
      perServer.set(r.servedBy, pList);
    }
  }

  const byStation: Record<string, KitchenPrepGroupStats> = {};
  for (const [id, list] of perStation) byStation[id] = summarizePrep(list);

  const byMarkedServedBy: Record<string, KitchenPrepGroupStats> = {};
  for (const [id, list] of perServer) byMarkedServedBy[id] = summarizePrep(list);

  return {
    ...summarizePrep(all),
    paidClearedExcluded,
    cancelledExcluded,
    clockSkewExcluded,
    byStation,
    byMarkedServedBy,
  };
}

export interface ServiceSpeedReport {
  readonly fromDate: BusinessDate;
  readonly toDate: BusinessDate;
  readonly targetSeconds: number;
  readonly minSample: number;
  readonly recordBeganAt: Date | null;
  readonly guest: GuestConfirmScore;
  readonly kitchen: KitchenPrepScore;
  readonly personNames: Readonly<Record<string, string>>;
  readonly stationMeta: Readonly<Record<string, { readonly name: string; readonly slaMinutes: number; readonly storeId: string }>>;
}

export async function getServiceSpeedReport(
  tx: Tx,
  actor: Actor,
  input: {
    storeIds: readonly string[];
    fromDate: string;
    toDate: string;
    targetSeconds?: number;
    minSample?: number;
  },
): Promise<ServiceSpeedReport> {
  if (input.storeIds.length === 0) {
    await authorize(tx, actor, 'view_financial_reports', {});
  } else {
    for (const storeId of input.storeIds) {
      await authorize(tx, actor, 'view_financial_reports', { storeId });
    }
  }

  const fromDate = parseBusinessDate(input.fromDate);
  const toDate = parseBusinessDate(input.toDate);
  const { start: from } = businessDayRange(fromDate);
  const { end: to } = businessDayRange(toDate);

  const targetSeconds = input.targetSeconds ?? DEFAULT_GUEST_COUNT_TARGET_SECONDS;
  const minSample = input.minSample ?? DEFAULT_MIN_SAMPLE_SIZE;

  const facts = await posV2Repo.listServiceSpeedFacts(tx, actor.orgId, {
    storeIds: input.storeIds,
    from,
    to,
  });

  return {
    fromDate,
    toDate,
    targetSeconds,
    minSample,
    recordBeganAt: facts.recordBeganAt,
    guest: scoreGuestConfirmations(facts.guestSessions, { targetSeconds, minSample }),
    kitchen: scoreKitchenPrep(facts.kitchenLines),
    personNames: facts.personNames,
    stationMeta: facts.stationMeta,
  };
}

/**
 * T-777 WO-28 slice 5 - what the replay would make of v1's records, before any of them is replayed. Reads v1 through each kind's own `listV1`, judges each document with
 * the kind's own classifier, and counts BY NAME: no amount, person, supplier or id ever leaves this file. Writes nothing.
 */
import { posV1Repo, withOrgPrincipal } from '@shareat/db';
import { REPLAY_KINDS } from '../../packages/domain/src/replay/kinds';
import { RefusalError } from '../../packages/domain/src/shared/refusal';
import type { ReplayKind, ReplayStore, V1Doc, V1Lister } from '../../packages/domain/src/replay/types';
import { classifyAdvance } from '../../packages/etl/src/replay/v1-advance-fields';
import { classifyCashRequest } from '../../packages/etl/src/replay/v1-cash-request-fields';
import { classifyExpense } from '../../packages/etl/src/replay/v1-expense-fields';
import { classifyPayment } from '../../packages/etl/src/replay/v1-payment-fields';
import { classifyReceipt } from '../../packages/etl/src/replay/v1-receipt-fields';
import { classifySalesDay } from '../../packages/etl/src/replay/v1-sales-day-fields';
import { classifyTransfer } from '../../packages/etl/src/replay/v1-transfer-fields';

interface Judged {
  readonly voided: boolean;
  readonly unknown: readonly string[];
  readonly gaps?: readonly string[];
  readonly problems?: readonly string[];
}

type Classifier = (data: Readonly<Record<string, unknown>>) => Judged;

const salesDay: Classifier = (data) => {
  const v = classifySalesDay(data);
  return { voided: v.voided, unknown: v.unknown, gaps: v.gaps.map((g) => g.field) };
};
const advance: Classifier = (data) => {
  const v = classifyAdvance(data);
  return { voided: v.voided, unknown: v.unknown, problems: v.problem ? [v.problem] : [] };
};

/** One classifier for every replay kind that reads v1 store documents. */
export const FIELD_CHECKS: Readonly<Record<string, Classifier>> = {
  sales_day: salesDay,
  // The day's own fields are judged by sales_day; this kind adds the day's transfers.
  remittance: (data) => {
    const verdicts = (data['transfers'] as Record<string, unknown>[]).map(classifyTransfer);
    return { voided: false, unknown: [...new Set(verdicts.flatMap((v) => v.unknown))], problems: verdicts.filter((v) => !v.voided).flatMap((v) => v.problems) };
  },
  cash_transfer: classifyTransfer,
  supplier_invoice: (data) => classifyReceipt(data),
  cash_request: (data) => {
    const v = classifyCashRequest(data);
    return { voided: v.state === 'voided', unknown: v.unknown, problems: v.state === 'refused' && v.problem ? [v.problem] : [] };
  },
  expense: (data) => classifyExpense(data),
  supplier_payment: (data) => classifyPayment(data),
  advance,
  advance_repayment: advance,
};

export interface KindResult {
  readonly kind: string;
  readonly listed: number;
  readonly voided: number;
  readonly passing: number;
  readonly unknown: Record<string, number>;
  readonly gaps: Record<string, number>;
  readonly problems: Record<string, number>;
  /** Why the list itself was refused, or null. */
  readonly refusal: string | null;
}

/** Problem sentences quote pesos; the report must not. */
export const noAmounts = (s: string): string => s.replace(/₱-?[\d.,]*\d/g, '₱…');

const count = (into: Record<string, number>, names: readonly string[]): void => {
  for (const n of names) into[n] = (into[n] ?? 0) + 1;
};

export async function checkKinds(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<KindResult[]> {
  const out: KindResult[] = [];
  for (const [name, judge] of Object.entries(FIELD_CHECKS)) {
    const kind = REPLAY_KINDS[name] as ReplayKind;
    let docs: V1Doc[] = [];
    let refusal: string | null = null;
    try {
      // The reader's range is advisory; the window is ours (the replay's own rule).
      docs = (await kind.listV1(lister, store, from, to)).filter((d) => {
        const day = kind.v1BusinessDate(d);
        return day.localeCompare(from) >= 0 && day.localeCompare(to) <= 0;
      });
    } catch (e) {
      // Only a refusal's own sentence: another error's message can carry an address.
      refusal = e instanceof RefusalError ? e.userMessage : 'the old ERP could not be listed';
    }
    const unknown: Record<string, number> = {};
    const gaps: Record<string, number> = {};
    const problems: Record<string, number> = {};
    let voided = 0;
    let passing = 0;
    for (const doc of docs) {
      const v = judge(doc.data);
      if (v.voided) {
        voided += 1;
        continue;
      }
      count(unknown, v.unknown);
      count(gaps, v.gaps ?? []);
      count(problems, (v.problems ?? []).map(noAmounts));
      if (v.unknown.length + (v.gaps?.length ?? 0) + (v.problems?.length ?? 0) === 0) passing += 1;
    }
    out.push({ kind: name, listed: docs.length, voided, passing, unknown, gaps, problems, refusal });
  }
  return out;
}

/** The check for one v2 store, or null when it has no v1 ERP store id saved. */
export async function runFieldCheck(orgId: string, storeId: string, lister: V1Lister, from: string, to: string): Promise<KindResult[] | null> {
  const link = await withOrgPrincipal(orgId, async (tx) => (await posV1Repo.listLiveLinks(tx, orgId)).find((l) => l.storeId === storeId));
  if (!link?.v1ErpStoreId) return null;
  return checkKinds(lister, { storeId, name: link.storeName, v1StoreId: link.v1ErpStoreId }, from, to);
}

/** True when the replay would refuse something for a field it does not know, or could not list a kind at all. */
export const failed = (results: readonly KindResult[]): boolean => results.some((r) => r.refusal !== null || Object.keys(r.unknown).length > 0);

export function reportLines(results: readonly KindResult[]): string[] {
  const out: string[] = [];
  for (const r of results) {
    out.push(r.refusal === null ? `${r.kind}: ${r.listed} listed, ${r.voided} voided, ${r.passing} passing` : `${r.kind}: LIST REFUSED: ${r.refusal}`);
    for (const [label, names] of [['unknown field', r.unknown], ['gap', r.gaps], ['problem', r.problems]] as const) {
      for (const [name, n] of Object.entries(names).sort(([a], [b]) => a.localeCompare(b))) out.push(`  ${label} ${name}: ${n}`);
    }
  }
  return out;
}

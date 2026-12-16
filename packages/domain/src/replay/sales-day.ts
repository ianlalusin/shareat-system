/**
 * T-725 R0 - the `sales_day` replay kind: a v1 ERP `stores/{id}/salesDays/{date}` document becomes a v2 sales day.
 * docs/tasks/725-replay-harness.md ("First kind sales_day (R0 proof)").
 *
 * ## How a day lands
 *  1. Every field of the v1 document is judged by `classifySalesDay` (packages/etl/src/replay/v1-sales-day-fields.ts): a voided v1 day, a field this replay does not
 *     know, or a field with a value and no v2 home REFUSES the day, naming the field. Nothing is fetched or written for a refused day.
 *  2. A date the replay did not make is never adopted: a live v2 sales day on the date refuses the record.
 *  3. The figures, tenders and channel rows come through the SAME function the day screen uses, `importSalesDay` (the POS day feed + the T-707 v1 platform pull), as the
 *     replay actor, so every v2 rule, create-block and audit applies. v1's own figures are NOT written: a v1 day cannot fill a v2 day alone (it has no unlimited /
 *     a la carte split), and the match compares v1's total against what v2 built.
 *  4. One `replay.sales_day_landed` audit row keeps the v1 provenance (who submitted, verified, signed off, the v1 status) as text.
 *
 * A wipe withdraws the day through `voidSalesDay` (a sales day is never hard-deleted: other tables point at it) and only if the replay actor created it.
 */
import { auditLogRepo, masterLinksRepo, salesDaysRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import type { Actor } from '@shareat/auth';
import { parseBusinessDate } from '@shareat/core/datetime';
import { compare, fromCentavos, money, moneyFromLegacyFloat, toCentavos } from '@shareat/core/money';
import { RefusalError } from '../shared/refusal';
import { importSalesDay } from '../sales-days/import';
import { voidSalesDay } from '../sales-days/verify';
import { classifySalesDay, gapSentence, pesoText, type SalesDayVerdict } from '../../../etl/src/replay/v1-sales-day-fields';
import type { Landed, Refused, ReplayContext, ReplayKind, ReplayStore, V1Doc, V1Lister } from './types';

function dateOf(doc: V1Doc): string {
  return doc.path.slice(doc.path.lastIndexOf('/') + 1);
}

function isoDate(s: string): boolean {
  try {
    parseBusinessDate(s);
    return true;
  } catch {
    return false;
  }
}

/** The v2 account a v1 account id is linked to FOR THIS STORE: a link made for this v1 store wins, an org-level link ('') is the fallback, another store's link never matches. */
export function accountLinkFor<L extends { v1Id: string; v1StoreId: string }>(links: readonly L[], v1Id: string, v1StoreId: string): L | undefined {
  const mine = links.filter((l) => l.v1Id === v1Id);
  return mine.find((l) => l.v1StoreId === v1StoreId) ?? mine.find((l) => l.v1StoreId === '');
}

/**
 * The OWN checks the import cannot do for itself: v1's per-account online remittance against the day's tender rows, and its branch-sales channel against the day's channel rows.
 * Returns a plain sentence for the first mismatch, or null. An account v1 deducted from (an expense) is expected to differ and is left to that check.
 */
async function ownMismatch(tx: Tx, orgId: string, v1StoreId: string, day: NonNullable<Awaited<ReturnType<typeof salesDaysRepo.getById>>>, data: Readonly<Record<string, unknown>>, verdict: SalesDayVerdict): Promise<string | null> {
  const own = verdict.own;
  const salesDayId = day.id;
  // The day's own figures: v1 field -> v2 column. Any difference refuses the day, naming the field and both values.
  const figures: readonly (readonly [string, string])[] = [
    ['totalSales', day.totalSales],
    ['seniorDiscount', day.seniorDiscount],
    ['pwdDiscount', day.pwdDiscount],
    ['otherDiscount', day.otherDiscount],
    ['comps', day.comps],
    ['cashPayments', day.cashCollected],
    ['eWalletPayments', day.onlineCollected],
    ['creditSales', day.creditSales],
  ];
  for (const [field, v2] of figures) {
    const v1 = pesoText(data[field]);
    if (v1 !== null && compare(money(v1), money(v2)) !== 0) return `${field} differs: v1 ₱${v1}, v2 ₱${v2}`;
  }
  if (own.branchSales !== null) {
    const channels = await salesDaysRepo.getChannelsForDay(tx, salesDayId);
    const branch = channels.find((c) => /branch/i.test(c.channelName));
    if (!branch) return `v2 has no branch-sales channel on this day for the ₱${own.branchSales} v1 holds in salesChannelBreakdown.branch_sales`;
    if (compare(money(branch.amount), money(own.branchSales)) !== 0) return `salesChannelBreakdown.branch_sales differs: v1 ₱${own.branchSales}, v2 ₱${branch.amount}`;
  }
  const accounts = Object.entries(own.onlineByAccount).filter(([a]) => !own.onlineDeductionAccounts.includes(a));
  if (accounts.length > 0) {
    const links = await masterLinksRepo.linksFor(tx, orgId, 'money_account');
    const tenders = await salesDaysRepo.getTendersForDay(tx, salesDayId);
    for (const [v1Account, v1Amount] of accounts) {
      const link = accountLinkFor(links, v1Account, v1StoreId);
      if (!link) return `no v2 money account is linked to v1 account ${v1Account}, so its online remittance of ₱${v1Amount} cannot be compared`;
      const v2 = fromCentavos(tenders.filter((t) => t.moneyAccountId === link.v2Id).reduce((sum, t) => sum + toCentavos(money(t.amount)), 0n));
      if (compare(v2, money(v1Amount)) !== 0) return `online amount differs for v1 account ${v1Account}: v1 ₱${v1Amount}, v2 ₱${v2}`;
    }
  }
  return null;
}

export const salesDayKind: ReplayKind = {
  kind: 'sales_day',
  label: 'Sales days',
  order: 10,

  listV1(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<V1Doc[]> {
    return lister.list(`stores/${store.v1StoreId}/salesDays`, from, to);
  },

  v1Amount(doc) {
    const total = doc.data['totalSales'];
    // A voided v1 day holds no revenue: it is refused, and its figure is not v1 money for the match.
    if (doc.data['status'] === 'voided' || typeof total !== 'number' || !Number.isFinite(total)) return null;
    return moneyFromLegacyFloat(total).value;
  },

  v1BusinessDate: dateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, ctx: ReplayContext): Promise<Landed | Refused> {
    const date = dateOf(doc);
    if (!isoDate(date)) return { refused: `the v1 document id "${date}" is not a date, so the day cannot be placed` };
    const verdict = classifySalesDay(doc.data);
    if (verdict.voided) {
      return { refused: `voided in v1${verdict.voidReason ? ` (${verdict.voidReason})` : ''}: v2 keeps no day for a voided date` };
    }
    if (verdict.unknown.length > 0) return { refused: `v1 holds a field this replay does not know: ${verdict.unknown.join(', ')}` };
    if (verdict.gaps.length > 0) {
      // A GAP: money v2 has no place for. The Gaps list on the match page reads these `gap.<field>` keys.
      return { refused: gapSentence(verdict), v1Checks: Object.fromEntries(verdict.gaps.map((x) => ['gap.' + x.field, x.amount ?? 'not a number'])) };
    }

    const live = await salesDaysRepo.findByBusinessDate(tx, actor.orgId, store.storeId, date);
    if (live) {
      return { refused: `v2 already has a sales day for ${date} (${live.status}) that the replay did not make; it is left alone. Withdraw it first if the replay should own the date` };
    }

    // The domain's own import. NOT `ifAbsent`: that mode treats a VOIDED day on the date as "already there", which would refuse every date after a wipe. A RefusalError (POS has no
    // sales for the date, the store is not linked, a create-block...) is the domain's sentence and becomes the refusal. If a person's day slipped in after the check above, the import
    // would re-import onto it; the createdBy check below then refuses and rolls the whole record back, so that day is untouched.
    const out = await importSalesDay(tx, actor, { storeId: store.storeId, businessDate: date }, ctx.fetchers);
    const day = await salesDaysRepo.getById(tx, actor.orgId, out.id);
    // Belt and braces: the import re-imports onto a live day if one slipped in after the check above. Returning a refusal rolls the whole record back.
    if (!day || day.createdBy !== actor.personId) {
      return { refused: `a v2 sales day for ${date} appeared while the replay ran; it was left alone` };
    }
    // OWN fields: a mismatch with what v2 built is a refusal (the whole record rolls back).
    const mismatch = await ownMismatch(tx, actor.orgId, store.v1StoreId, day, doc.data, verdict);
    if (mismatch) return { refused: mismatch };
    if (verdict.note) await salesDaysRepo.setNote(tx, actor.orgId, day.id, verdict.note);
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'replay.sales_day_landed',
      storeId: store.storeId,
      entityId: day.id,
      before: null,
      after: {
        v1Path: doc.path,
        businessDate: date,
        v1Status: verdict.status,
        v1Total: salesDayKind.v1Amount(doc),
        v2Total: day.totalSales,
        v1Kept: verdict.kept,
        v1CheckedBy: verdict.checkedBy,
        platform: out.platform?.message ?? null,
      },
      source: 'manual',
    });
    return { v2Table: 'sales_days', v2Id: day.id, ...(Object.keys(verdict.checks).length > 0 ? { v1Checks: verdict.checks } : {}) };
  },

  v2Totals(tx, orgId, input) {
    return v1ReplayRepo.salesDayTotalsOfLinks(tx, orgId, input);
  },

  async wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string) {
    if (link.v2Table !== 'sales_days' || !link.v2Id) return { blocked: 'the link does not name a sales day' };
    const day = await salesDaysRepo.getById(tx, actor.orgId, link.v2Id);
    if (!day || day.status === 'voided') return 'wiped'; // nothing left to take back
    // The one safety rule of a wipe: only what the replay itself made.
    if (day.createdBy !== actor.personId) return { blocked: 'that sales day was not created by the replay, so it is left alone' };
    try {
      await voidSalesDay(tx, actor, day.id, `Withdrawn by the v1 replay wipe (run ${runId})`);
    } catch (e) {
      if (e instanceof RefusalError) return { blocked: e.userMessage };
      throw e;
    }
    return 'wiped';
  },
};

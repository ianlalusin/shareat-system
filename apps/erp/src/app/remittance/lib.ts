/**
 * Server-only helpers for the remittance screens. T-143, bible row 157.
 *
 * ⭐ Every figure here is DERIVED. `endDayReports` asks the ledger what the cashier actually holds
 * on each date — it does not sum document types, so a document type nobody has invented yet is
 * already counted.
 */
import { toBusinessDate } from '@shareat/core/datetime';
import { moneyAccountsRepo, remittanceRepo, storesRepo, type EndDayReport } from '@shareat/db';
import { listCashCustodyFindings, remittanceStateOf } from '@shareat/domain';
import { withOrgPrincipal } from '../expenses/lib';
import { isStaffFloat } from '../../lib/pay-from-balance';

export { peso } from '../../lib/format';
export { listStores, withOrgPrincipal } from '../expenses/lib';
export type { StoreOption } from '../expenses/lib';

export interface DayRow extends EndDayReport {
  state: 'nothing_owed' | 'unremitted' | 'partially_remitted' | 'remitted';
}

export async function endDays(orgId: string, storeId: string, upTo: string): Promise<DayRow[]> {
  return withOrgPrincipal(orgId, async (tx) => {
    const rows = await remittanceRepo.endDayReports(tx, orgId, { storeId, upTo });
    return rows.map((r) => ({ ...r, state: remittanceStateOf(r) }));
  });
}

/** T-316 / T-777 S9: where the store's till float stands against its configured target. */
export async function tillFloorPosition(orgId: string, storeId: string, upTo: string) {
  return withOrgPrincipal(orgId, (tx) => remittanceRepo.tillFloorPosition(tx, orgId, { storeId, upTo }));
}

/** The cashier accounts money can be handed over FROM, with what each holds. */
export async function cashierAccounts(orgId: string, storeId: string) {
  return withOrgPrincipal(orgId, async (tx) => {
    const accounts = await moneyAccountsRepo.listMoneyAccounts(tx, orgId, {
      storeId,
      custodian: 'cashier',
    });
    return Promise.all(
      accounts.map(async (a) => ({
        ...a,
        balance: await moneyAccountsRepo.balanceOf(tx, orgId, a),
      })),
    );
  });
}

/** Where it lands. ⚠️ Office only — a remittance runs cashier → office, never the other way. */
export async function officeAccounts(orgId: string, storeId: string) {
  return withOrgPrincipal(orgId, (tx) =>
    moneyAccountsRepo.listMoneyAccounts(tx, orgId, { storeId, custodian: 'office' }),
  );
}

export async function recentRemittances(orgId: string, storeId?: string) {
  return withOrgPrincipal(orgId, (tx) => remittanceRepo.listRemittances(tx, orgId, storeId));
}

/** ⭐ The list that must not hide (Ian, bible row 147). */
export async function openVariances(orgId: string, storeId?: string) {
  return withOrgPrincipal(orgId, async (tx) => {
    const rows = await remittanceRepo.listVariances(tx, orgId, 'open', storeId);
    const cache = new Map<string, Promise<Map<string, string>>>();
    const storeBalances = (sid: string) => {
      let p = cache.get(sid);
      if (!p) cache.set(sid, (p = moneyAccountsRepo.balancesFor(tx, orgId, sid)));
      return p;
    };
    // T-366 S2 / R5: a charge is credited to the cashier account the handover came from. With one
    // account nothing needs choosing; with several the screen asks, so each row carries its own.
    // `storeId` comes from `listVariances`' own join now (T-366 S3 audit finding 5, round 2) — one
    // query, not a getById per row.
    return Promise.all(
      rows.map(async (v) => {
        const raw = await remittanceRepo.fromAccountsFor(tx, v.remittanceId);
        // One balancesFor per store (cached), not a getById + balanceOf per account.
        const fromAccounts = await Promise.all(
          raw.map(async (a) => {
            const m = await storeBalances(v.storeId);
            return { ...a, balance: isStaffFloat(a) ? null : (m.get(a.id) ?? '0.00') };
          }),
        );
        return { ...v, fromAccounts };
      }),
    );
  });
}

/** T-366 S3 audit round 3 finding 1 — the org-wide count, so the page can say how many more sit
 *  at other stores without listing them (bible row 147). */
export async function openVarianceCountForOrg(orgId: string): Promise<number> {
  return withOrgPrincipal(orgId, (tx) => remittanceRepo.countOpenVariances(tx, orgId));
}

export const STATE_LABEL: Record<string, string> = {
  nothing_owed: 'Nothing owed',
  unremitted: 'Not remitted',
  partially_remitted: 'Partly remitted',
  remitted: 'Remitted',
};

export function today(): string {
  return toBusinessDate();
}

// -------------------------------------------------------------------------------------
// T-152 — the cash-custody policy, and the findings that watch it
// -------------------------------------------------------------------------------------

/** The three T-152 kinds. ⚠️ A store-scoped finding is matched to this store, but an **org-wide**
 *  one (`storeId === null`) is always kept — filtering strictly by store would silently drop it.
 *
 *  ⛔ **T-187 (2026-09-20) FALSIFIED THIS COMMENT'S EXAMPLE, FROM ANOTHER FILE, WITH NO LINE OF THE
 *  CHANGE LANDING HERE.** It used to read *"which `serviceChargeFloatAgeing` always is"*. That
 *  detector was regrouped per store and **now never emits `storeId: null`**, so the null branch is
 *  dead for this kind. The filter is still correct; the example was the part that rotted.
 *
 *  ⚠️ **And a user-visible change rode along, recorded here because it appears in no diff:** this
 *  finding used to show on **every** store's remittance page and now shows only on its own. That is
 *  the point of the regroup, not a regression — but nobody chose it on this screen.
 *
 *  ⭐ Keep the null branch. It is live for any future org-wide kind, and bible row 204 is why the
 *  example is now stated as history rather than as a fact this comment has to maintain. */
const CASH_CUSTODY_KINDS = new Set([
  'unremittedCeilingBreached',
  'remittanceOverdue',
  'serviceChargeFloatAgeing',
]);

/**
 * ⭐ **Flagged means COUNTED, not coloured** (bible row 147).
 *
 * ⚠️ **These are derived on every read**, like every other finding — there is no stored count to
 * go stale. Row 146 records what a cached derived status cost v1: an admin "recompute" button for
 * days stuck on `partially_remitted`.
 */
export async function cashCustodyFindings(orgId: string, storeId: string) {
  return withOrgPrincipal(orgId, async (tx) => {
    const feed = await listCashCustodyFindings(tx, orgId);
    return feed.findings.filter(
      (f) => CASH_CUSTODY_KINDS.has(f.kind) && (f.storeId === null || f.storeId === storeId),
    );
  });
}

export async function storeCashPolicy(orgId: string, storeId: string) {
  return withOrgPrincipal(orgId, (tx) => storesRepo.cashPolicy(tx, orgId, storeId));
}

export const CADENCE_LABEL: Record<string, string> = {
  daily: 'Daily',
  every_3_days: 'Every 3 days',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

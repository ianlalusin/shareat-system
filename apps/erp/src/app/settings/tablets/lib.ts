/**
 * T-667 S5 - the reads behind the Tablets page (`/settings/tablets`). Pure helpers first (so the rules are testable without a database), then the loader.
 *
 * ⛔ Every read is gated at the store it reads: the tablets and cash registers by `pair_pos_tablet` (the page's own store list; `loadTills` authorizes again),
 * the staff list by the staff loader (`rosterForStore`: `enrol_staff` or `manage_attendance` at that store), the clock tablets by `manage_attendance`.
 * A viewer who may see a store's tablets but not its staff gets the tablets and a one-line note, never someone else's staff.
 */
import { can, staffCodeToTabletEmployeeId, AuthorizationError, type Actor } from '@shareat/auth';
import { accessRepo, clockTerminalsRepo, pinAttemptsRepo, posPreflightRepo, posTabletPairingsRepo, posV2Repo, sessionsRepo, type ClockTerminalRow } from '@shareat/db';
import { getMaxCashierSessions } from '@shareat/domain';
import { withOrgPrincipal, rosterForStore, staffStoresFor } from '../../staff/lib';
import { terminalsForStore } from '../../attendance/terminals/lib';
import { loadTills } from '../../admin/pos-tablets/lib';

type Till = Awaited<ReturnType<typeof loadTills>>;

/** A tablet's state, in the words the page uses: still working, or not used for 30 days (staff cannot sign in on it; it must be set up again). */
export type TabletState = 'ready' | 'unused';

/** The same 30-day idle rule `resolvePosTabletState` / `findByTokenHash` apply: `coalesce(last_used_at, paired_at)` older than 30 days. */
export function tabletState(row: { lastUsedAt: Date | null; pairedAt: Date }, now: Date): TabletState {
  const last = (row.lastUsedAt ?? row.pairedAt).getTime();
  return now.getTime() - last > posTabletPairingsRepo.PAIRING_IDLE_DAYS * 24 * 60 * 60 * 1000 ? 'unused' : 'ready';
}

/** A staff member's sign-in state on a tablet: `ready`; `no_pin` (may sell, no PIN yet); `cannot` (their position does not let them use the POS at all). */
export type StaffStatus = 'ready' | 'no_pin' | 'cannot';
export function staffStatus(f: { maySell: boolean; hasPin: boolean }): StaffStatus {
  if (!f.maySell) return 'cannot';
  return f.hasPin ? 'ready' : 'no_pin';
}

/** The jobs a person may use a tablet for. Today only the Cashier job exists (`record_sale`); S7 adds Kitchen (`serve_pos_ticket`) and Server (`request_pos_refill`). */
export type TabletJobName = 'Cashier';
export function jobsFor(f: { maySell: boolean }): TabletJobName[] {
  return f.maySell ? ['Cashier'] : [];
}

export interface TabletRowView {
  readonly id: string;
  /** T-766 S1: the tablet's number in its store (1, 2, 3 in link order; never reused). */
  readonly tabletNo: number;
  /** T-766 S1: the POS switch. */
  readonly posEnabled: boolean;
  /** T-766 S2: the Clock switch - on when the tablet has a live clock terminal. */
  readonly clockOn: boolean;
  /** T-785 S3: the Stockroom switch. */
  readonly stockroomEnabled: boolean;
  readonly label: string;
  readonly state: TabletState;
  readonly lastUsedAt: Date | null;
  readonly pairedAt: Date;
  readonly pairedByName: string;
  /** T-676 R7: who is signed in on this tablet right now (a live PIN session), with since when; null = nobody. */
  readonly signedIn: { readonly name: string; readonly since: Date } | null;
  /** The cash register this tablet holds (Cashier job), with its receipt printer settings, or null. */
  readonly register: { readonly terminalId: string; readonly terminalNo: number; readonly copies: number; readonly autoPrint: boolean; tableQr: boolean } | null;
}

export interface EarlierTabletView {
  readonly id: string;
  readonly label: string;
  readonly pairedByName: string;
  readonly pairedAt: Date;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date;
}

export interface StaffRowView {
  readonly employmentId: string;
  readonly personId: string;
  readonly name: string;
  readonly staffCode: string;
  /** What the person types on the tablet (`7`), or null when their badge code is not a 1-3 digit one (they use Manager sign-in). */
  readonly employeeId: string | null;
  readonly positions: string;
  readonly jobs: TabletJobName[];
  readonly status: StaffStatus;
  /** Five wrong manager PINs lock this person's approvals for 24 hours. */
  readonly locked: { readonly capped: boolean; readonly cappedAt: Date | null };
}

export interface StoreTabletsView {
  readonly store: { readonly id: string; readonly name: string };
  readonly tablets: TabletRowView[];
  readonly earlier: EarlierTabletView[];
  /** Null when the viewer may not see this store's staff. */
  readonly staff: StaffRowView[] | null;
  readonly tills: Till;
  /** T-676 R4/R7: how many cashier tablets of this store may be signed in at once (1 when never set), and whether the viewer may change it (manage_store_settings here). */
  readonly cashierLimit: number;
  readonly canSetLimit: boolean;
  /** Live clock terminals that belong to NO linked tablet (set up by the pasted token), read-only (null when the viewer may not see them). */
  readonly clock: ClockTerminalRow[] | null;
  /** T-766 S2: may the viewer switch a tablet's Clock on or off here (`provision_clock_terminal` at this store: administrators)? */
  readonly canClock: boolean;
}

export interface TabletsPageView {
  readonly stores: StoreTabletsView[];
  /** May the viewer clear a locked person (`manage_users`, org-wide: an administrator)? */
  readonly canClearLock: boolean;
  readonly viewerId: string;
}

/** Order for the staff list: people who still need a PIN first (the card header counts them), then by name. */
export function orderStaff(rows: readonly StaffRowView[]): StaffRowView[] {
  const rank: Record<StaffStatus, number> = { no_pin: 0, ready: 1, cannot: 2 };
  return [...rows].sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
}

async function loadStaff(actor: Actor, storeId: string): Promise<StaffRowView[] | null> {
  let roster;
  try {
    roster = await rosterForStore(actor, storeId);
  } catch (err) {
    if (err instanceof AuthorizationError) return null;
    throw err;
  }
  if (roster.length === 0) return [];
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const withPin = await posPreflightRepo.personIdsWithLivePin(tx, actor.orgId, roster.map((r) => r.personId));
    const out: StaffRowView[] = [];
    for (const r of roster) {
      const who = { personId: r.personId, orgId: actor.orgId };
      // The same people the tablet's sign-in list shows (snapshot.ts): an open employment here and `personMaySignInAtStore`; selling is `record_sale` at the store.
      const maySign = await accessRepo.personMaySignInAtStore(tx, r.personId, storeId);
      const maySell = maySign && (await can(tx, who, 'record_sale', { storeId }));
      const lock = await pinAttemptsRepo.statusForActor(tx, actor.orgId, r.personId);
      out.push({
        employmentId: r.id,
        personId: r.personId,
        name: r.displayName,
        staffCode: r.staffCode,
        employeeId: staffCodeToTabletEmployeeId(r.staffCode),
        positions: r.positions.map((p) => p.name).join(', '),
        jobs: jobsFor({ maySell }),
        status: staffStatus({ maySell, hasPin: withPin.has(r.personId) }),
        locked: lock,
      });
    }
    return orderStaff(out);
  });
}

/** T-676 R7: who is signed in on which tablet of the store (the oldest-first live cashier sessions, one line per tablet), the store's limit, and whether the viewer may set it. */
async function loadCashierState(actor: Actor, storeId: string): Promise<{ signedByTablet: Map<string, { name: string; since: Date }>; cashierLimit: number; canSetLimit: boolean }> {
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const live = await sessionsRepo.listLiveCashierSessionsForStore(tx, actor.orgId, storeId);
    const names = await posV2Repo.listPersonNames(tx, actor.orgId, [...new Set(live.map((l) => l.personId))]);
    const signedByTablet = new Map<string, { name: string; since: Date }>();
    // Newest last: when one tablet holds two live sessions the page shows the latest.
    for (const l of live) signedByTablet.set(l.deviceId, { name: names.get(l.personId) ?? 'Someone', since: l.issuedAt });
    return { signedByTablet, cashierLimit: await getMaxCashierSessions(tx, actor.orgId, storeId), canSetLimit: await can(tx, actor, 'manage_store_settings', { storeId }) };
  });
}

export async function loadTabletsPage(actor: Actor, stores: readonly { id: string; name: string }[], now: Date = new Date()): Promise<TabletsPageView> {
  const rows = await withOrgPrincipal(actor.orgId, (tx) => posTabletPairingsRepo.listForStores(tx, actor.orgId, stores.map((s) => s.id)));
  const staffStores = new Set((await staffStoresFor(actor)).map((s) => s.id));
  const out: StoreTabletsView[] = [];
  for (const s of stores) {
    const tills = await loadTills(actor, s.id);
    const { signedByTablet, cashierLimit, canSetLimit } = await loadCashierState(actor, s.id);
    const mine = rows.filter((r) => r.storeId === s.id);
    const { liveClockPairings, canClock } = await withOrgPrincipal(actor.orgId, async (tx) => ({
      liveClockPairings: new Set((await clockTerminalsRepo.listLiveByPairings(tx, actor.orgId, mine.map((r) => r.id))).map((c) => c.pairingId)),
      canClock: await can(tx, actor, 'provision_clock_terminal', { storeId: s.id }),
    }));
    const tablets: TabletRowView[] = mine
      .filter((r) => !r.revokedAt)
      .map((r) => {
        const t = tills.terminals.find((x) => x.pairingId === r.id);
        return {
          id: r.id,
          tabletNo: r.tabletNo,
          posEnabled: r.posEnabled,
          clockOn: liveClockPairings.has(r.id),
          stockroomEnabled: r.stockroomEnabled,
          label: r.label,
          state: tabletState(r, now),
          lastUsedAt: r.lastUsedAt,
          pairedAt: r.pairedAt,
          pairedByName: r.pairedByName,
          signedIn: signedByTablet.get(r.id) ?? null,
          register: t ? { terminalId: t.id, terminalNo: t.terminalNo, copies: t.receiptCopies, autoPrint: t.autoPrintReceipt, tableQr: t.autoPrintTableCode } : null,
        };
      })
      .sort((a, b) => a.tabletNo - b.tabletNo);
    const earlier: EarlierTabletView[] = mine
      .filter((r) => r.revokedAt)
      .map((r) => ({ id: r.id, label: r.label, pairedByName: r.pairedByName, pairedAt: r.pairedAt, lastUsedAt: r.lastUsedAt, revokedAt: r.revokedAt! }));
    const staff = staffStores.has(s.id) ? await loadStaff(actor, s.id) : null;
    let clock: ClockTerminalRow[] | null = null;
    try {
      clock = (await terminalsForStore(actor.orgId, actor, s.id)).filter((c) => c.pairingId === null);
    } catch (err) {
      if (!(err instanceof AuthorizationError)) throw err;
    }
    out.push({ store: s, tablets, earlier, staff, tills, cashierLimit, canSetLimit, clock, canClock });
  }
  const canClearLock = await withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'manage_users', {}));
  return { stores: out, canClearLock, viewerId: actor.personId };
}

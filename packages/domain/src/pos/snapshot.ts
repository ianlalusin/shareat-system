/**
 * T-525 R7 and R8 - what the store tablet reads: the snapshot (everything it needs to sell offline, as one closed list, row 430) and the 3-second state poll.
 * docs/tasks/525-pos-v2-apis.md.
 *
 * The snapshot holds NOTHING outside the list below, and no PIN material of any kind (the tablet signs a person in with its own device-only verifier, A6).
 * The tablet fetches it at sign-in and every 5 minutes and never blanks a good snapshot on a failed fetch (A6, T-508): that rule is T-530's, stated here so
 * the route's author sees it.
 */
import { createHash } from 'node:crypto';
import { can, heldCapabilities, type Actor } from '@shareat/auth';
import { logger } from '@shareat/core/logger';
import { accessRepo, dinerFeedbackRepo, dinerOrdersRepo, dinerServiceRepo, lobbyRepo, organizationsRepo, posStoreSetupRepo, posV1Repo, posV2Repo, RefusalError, storesRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import { canonicalJson } from '../menu/project';
import { loadStoreMenu } from '../menu/load-store-menu';
import { refuse } from '../shared/refusal';
import { receiptIdentityOf, type ReceiptIdentity } from './receipt-identity';
import { POS_NOT_SWITCHED_ON, type PosPairing } from './inbox';
import { listReservationsForTablet, type ReservationView } from './reservations';
import { listKitchenQueue, listOpenStands, listRefillableTables, listRefillQueue } from './sale';
import { businessDateOf, readRules, requireStoreScope, type PosDeps } from './shared';
import { soldOutToday } from './sold-out';
import { listPendingChangeKinds, listPendingChangeRequests } from './change-requests';
import { readPartySizeMax, readPosOfflineRules, readRefillSideMax } from '../business-rules/pos-rules';
import { activeReasonsForOrg } from './reason-options';
import type { SnapshotReason } from './rules-leaf';

/** The POS capabilities the tablet greys its buttons by (the closed list of R7's `staff`). */
const POS_CAPABILITIES = ['record_sale', 'request_pos_refill', 'serve_pos_ticket', 'confirm_pos_heads', 'approve_pos_correction'] as const;
export const NO_TILL_NUMBER = 'This tablet has no till number yet. Ask a manager.';

export interface PosSnapshot {
  body: {
    store: { storeId: string; /** T-601 S5: the store code the server puts in the receipt number; an older cached snapshot lacks it. */ code: string; name: string; mode: string; terminalNo: number; vatRegistered: boolean; receiptCopies: number; /** T-671 S3: print at payment (default off, like v1); an older cached snapshot lacks it (= off). */ autoPrintReceipt: boolean; /** T-805: print the table's QR when a table starts (default on); an older cached snapshot lacks it (= on). */ autoPrintTableCode: boolean; /** T-585: who the receipt says issued it (legal name, TIN + branch, address, contact); an older cached snapshot lacks it. */ identity: ReceiptIdentity };
    menu: Awaited<ReturnType<typeof loadStoreMenu>>;
    /** T-654 S2: what the store marked sold out for its CURRENT business day (the whole item has variantId null), so an offline tablet greys it too. The state poll carries the live list. An older cached snapshot lacks it. */
    soldOut: { menuItemId: string; variantId: string | null }[];
    /** The business day these marks belong to (a tablet whose own clock is on a later day ignores them). */
    soldOutBusinessDate: string;
    stands: { id: string; number: number; /** T-655: the optional table name; an older cached snapshot lacks it. */ name: string | null }[];
    tenders: { id: string; name: string; kind: string }[];
    discountPresets: { id: string; name: string; valueType: string; value: string }[];
    /** T-627: the store's active charges (leftover, an extra griller), for the till's Add charge list. An older cached snapshot lacks it. */
    chargePresets: { id: string; name: string; amount: string; perUnit: boolean; percent?: string; isGriller?: true }[];
    /** T-628: the store's reservations that still matter (booked, seated, and cancelled / no-show ones whose money is not settled) with the deposit held on each, so the tablet can list, seat and apply them offline. An older cached snapshot lacks it. */
    reservations: ReservationView[];
    rules: { vatPercentBasisPoints: number; scPwdPercentBasisPoints: number; businessDayStartHour: number; tableWarnMinutes: number; /** T-558: display hint only (centavos); the tablet never enforces it. */ saleVarianceToleranceCentavos: number; /** T-576: the tablet asks for a manager PIN on a line cancel / line discount when true. */ requirePinLineActions: boolean; /** T-621: unsent offline sales (centavos) at or above which the till warns; display only. */ offlineUnsentWarnCentavos: number; /** T-621: whole hours offline between automatic offline X-slips. */ offlineXSlipHours: number; /** T-670: the most of one side a refill request may ask for (pos.refill_side_max). */ refillSideMax: number; /** T-741 S2: the most people one reservation or table can hold (pos.party_size_max). */ partySizeMax: number };
    /** T-741 S3: the company's ACTIVE reasons for the cancel / void / kitchen / unlock / birthday-decline / claim-reject lists, in order (the tablet adds "Other" itself). A cached snapshot without it gives [] (only "Other" shows). */
    reasons: SnapshotReason[];
    staff: { personId: string; displayName: string; employeeId: string; posCapabilities: string[] }[];
    device: { pairingId: string; lastSeq: number; lastTerminalSeq: number };
    businessDate: string;
  };
  /** The quoted sha256 of the canonical JSON body. */
  etag: string;
  nextChangeAt: string | null;
}

export async function buildPosSnapshot(tx: Tx, input: { pairing: PosPairing }, deps?: PosDeps): Promise<PosSnapshot> {
  const { orgId, storeId, pairingId } = input.pairing;
  const store = await posV2Repo.getPosStore(tx, orgId, storeId);
  if (!store || store.mode === 'off') throw refuse('pos: store switched off', POS_NOT_SWITCHED_ON);
  const terminal = await posV2Repo.getTerminalForPairing(tx, orgId, storeId, pairingId);
  if (!terminal) throw refuse('pos: pairing has no terminal', NO_TILL_NUMBER);
  const storeRow = await storesRepo.getById(tx, orgId, storeId);
  const menu = await loadStoreMenu(tx, orgId, storeId, undefined, { showWithdrawnStore: true }); // T-527b: a sold-out dish stays on the tablet, greyed (row 307)
  const businessDate = await businessDateOf(tx, orgId, storeId, deps);
  const rules = await readRules(tx, orgId, businessDate, deps);
  const offline = await readPosOfflineRules(tx, orgId, businessDate); // T-621: its own reader (not in the injectable PosRules)

  // Who may sign in at this store NOW, with the 3-digit code they type and only the POS capabilities authorize() grants them here.
  const staff: PosSnapshot['body']['staff'] = [];
  for (const c of await posV2Repo.listOpenEmploymentsAtStore(tx, orgId, storeId)) {
    if (!(await accessRepo.personMaySignInAtStore(tx, c.personId, storeId))) continue;
    const actor = { personId: c.personId, orgId };
    const posCapabilities: string[] = [];
    for (const cap of POS_CAPABILITIES) if (await can(tx, actor, cap, { storeId })) posCapabilities.push(cap);
    staff.push({ personId: c.personId, displayName: c.displayName, employeeId: c.staffCode.slice(3), posCapabilities });
  }

  const body: PosSnapshot['body'] = {
    store: { storeId, code: storeRow?.code ?? '', name: storeRow?.name ?? '', mode: store.mode, terminalNo: terminal.terminalNo, receiptCopies: terminal.receiptCopies, autoPrintReceipt: terminal.autoPrintReceipt, autoPrintTableCode: terminal.autoPrintTableCode, vatRegistered: (await posV2Repo.getOrgTaxType(tx, orgId)) === 'vat', identity: receiptIdentityOf((await organizationsRepo.identityOf(tx, orgId)) ?? { name: '', legalName: null, tin: null }, storeRow ?? { tinBranchCode: null, address: null, contactNumber: null }) }, // T-528 R1: the tablet prices with the org's own VAT status
    menu,
    ...(await (async () => {
      const s = await soldOutToday(tx, orgId, storeId, deps);
      return { soldOut: s.marks.map((m) => ({ menuItemId: m.menuItemId, variantId: m.variantId })), soldOutBusinessDate: s.businessDate };
    })()),
    stands: (await posV2Repo.listActiveStands(tx, orgId, storeId)).map((s) => ({ id: s.id, number: s.number, name: s.name })),
    tenders: (await posV1Repo.listTendersByStore(tx, orgId, storeId)).filter((t) => t.isActive).map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
    discountPresets: (await posV2Repo.listActivePresets(tx, orgId, storeId)).map((p) => ({ id: p.id, name: p.name, valueType: p.valueType, value: p.value })),
    // T-727: the griller charge carries `isGriller: true` (the key is absent on every other charge, so a snapshot without a griller is byte-for-byte what it was).
    chargePresets: await (async () => {
      const grillerIds = new Set((await posStoreSetupRepo.listChargeOptions(tx, orgId)).filter((o) => o.isGriller && o.status === 'active').map((o) => o.id));
      return (await posV2Repo.listActiveChargePresets(tx, orgId, storeId)).map((p) => ({ id: p.id, name: p.name, amount: p.amount, perUnit: p.perUnit, ...(p.percent === null ? {} : { percent: p.percent }), ...(grillerIds.has(p.chargeOptionId) ? { isGriller: true } : {}) }));
    })(),
    reservations: await listReservationsForTablet(tx, orgId, storeId, deps?.now ? deps.now() : new Date()),
    rules: {
      vatPercentBasisPoints: Number(rules.vatPercentBasisPoints),
      scPwdPercentBasisPoints: Number(rules.scPwdPercentBasisPoints),
      businessDayStartHour: rules.businessDayStartHour,
      tableWarnMinutes: rules.tableWarnMinutes,
      saleVarianceToleranceCentavos: Number(rules.saleVarianceToleranceCentavos),
      requirePinLineActions: rules.requirePinLineActions === true,
      offlineUnsentWarnCentavos: Number(offline.offlineUnsentWarnCentavos),
      offlineXSlipHours: offline.offlineXSlipHours,
      refillSideMax: await readRefillSideMax(tx, orgId, businessDate),
      partySizeMax: await readPartySizeMax(tx, orgId, businessDate),
    },
    reasons: await activeReasonsForOrg(tx, orgId),
    staff,
    device: {
      pairingId,
      lastSeq: await posV2Repo.maxSeqForPairing(tx, orgId, storeId, pairingId),
      lastTerminalSeq: await posV2Repo.maxTerminalSeq(tx, orgId, terminal.id),
    },
    businessDate,
  };
  return { body, etag: `"${createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex')}"`, nextChangeAt: menu.nextChangeAt };
}

/** The route's door: one org-scoped transaction around `buildPosSnapshot`. */
export function loadPosSnapshot(pairing: PosPairing, deps?: PosDeps): Promise<PosSnapshot> {
  return withOrgPrincipal(pairing.orgId, (tx) => buildPosSnapshot(tx, { pairing }, deps));
}

// ---------------------------------------------------------------------------------------------------------------------
// R8 - the state poll
// ---------------------------------------------------------------------------------------------------------------------
export interface PosPollSignals {
  /** Pending phone orders + open phone service requests fingerprint (`orders|service`). */
  p?: string;
  /** Live lobby entries + enabled/paused fingerprint (paired tablet with `record_sale` only). */
  l?: string;
  /** Open birthday song requests fingerprint (paired tablet with `record_sale` only). */
  b?: string;
  /** Open feedback alert count (`manage_diner_feedback` only). */
  f?: number;
}

export type PosStateAnswer =
  | { status: 'forbidden' }
  | { status: 'not_modified'; signals?: PosPollSignals }
  | { status: 'ok'; signals?: PosPollSignals; body: { stateVersion: number; openStands: unknown[] | null; kitchenQueue: unknown[] | null; refillQueue: unknown[] | null; refillTables: unknown[] | null; /** T-681 S3: the pending change requests: full rows for a person who holds record_sale (the cashier list), just {sessionId, kind} for one who only asks for refills (a table badge); null for the rest. */ changeRequests: unknown[] | null; /** T-654 S2: today's sold-out marks of the store, for a person who sells or asks for refills; null for the others. */ soldOut: { menuItemId: string; variantId: string | null }[] | null; /** The business day of `soldOut` (null when soldOut is). */ soldOutDate: string | null } };

/**
 * The fingerprints, from ONE capability lookup (`heldCapabilities`, three queries) instead of one `can()` per capability. A held capability only decides which fingerprints the
 * person may see, never what the lists contain: the list reads below still go through their own checks.
 */
async function readSignals(tx: Tx, actor: Actor, storeId: string, touchLobby: boolean): Promise<PosPollSignals> {
  const held = await heldCapabilities(tx, actor, storeId);
  const canSell = held.has('record_sale');
  const signals: PosPollSignals = {};
  if (canSell || held.has('request_pos_refill')) {
    const [oSig, sSig] = await Promise.all([
      dinerOrdersRepo.pendingSignal(tx, actor.orgId, storeId),
      dinerServiceRepo.openSignal(tx, actor.orgId, storeId),
    ]);
    signals.p = `${oSig}|${sSig}`;
  }
  if (touchLobby && canSell) {
    await lobbyRepo.stampPosSeenIfStale(tx, actor.orgId, storeId, 30);
    const lb = await lobbyRepo.lobbyPollSignals(tx, actor.orgId, storeId);
    signals.l = lb.lobby;
    signals.b = lb.birthday;
  }
  if (held.has('manage_diner_feedback')) signals.f = await dinerFeedbackRepo.countOpenAlerts(tx, actor.orgId, storeId);
  return signals;
}

/**
 * The signals are an optimisation, never a dependency: they run inside a SAVEPOINT, so a failing read rolls back only itself and the state poll still answers.
 * On failure it logs once (the error's name only, no SQL, no values) and returns undefined: no `x-pos-signals` header, and the screens keep their 60-second safety beat.
 */
async function readSignalsIsolated(tx: Tx, actor: Actor, storeId: string, touchLobby: boolean): Promise<PosPollSignals | undefined> {
  try {
    return await tx.transaction((sp) => readSignals(sp, actor, storeId, touchLobby));
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.name : 'unknown', storeId }, 'pos state: the signal read failed inside its savepoint; the state poll answers without signals');
    return undefined;
  }
}

/**
 * `since` is the version the screen already holds (-1 when it has none). Store scope is judged FIRST, so a 304 never confirms another store's version;
 * then the one-row `state_version` check; only a changed version runs the lists, and each list only for a person who holds its capability (the others are
 * `null`, not a refusal: a cashier's tablet gets stands, a kitchen screen gets its queue).
 * Lightweight `signals` (and the throttled `lobby_stores.pos_seen_at` heartbeat for paired tablets holding `record_sale`) ride on both 304 and 200 so the
 * shell's Lobby, Birthday, PhoneRequests and Feedback pollers stay quiet until something actually changes.
 */
export function readPosState(actor: Actor, input: { storeId: string; since: number; stationId?: string; touchLobby?: boolean }): Promise<PosStateAnswer> {
  return withOrgPrincipal(actor.orgId, async (tx): Promise<PosStateAnswer> => {
    try {
      await requireStoreScope(tx, actor, input.storeId);
    } catch (err) {
      if (err instanceof RefusalError) return { status: 'forbidden' };
      throw err;
    }
    const at = { storeId: input.storeId };
    const version = (await posV2Repo.getStateVersion(tx, actor.orgId, input.storeId)) ?? 0;
    const signals = await readSignalsIsolated(tx, actor, input.storeId, input.touchLobby === true);
    const withSignals = signals ? { signals } : {};
    if (input.since === version) return { status: 'not_modified', ...withSignals };
    const [canSell, canRefill] = await Promise.all([can(tx, actor, 'record_sale', at), can(tx, actor, 'request_pos_refill', at)]);
    // T-671 S5 (v1 SessionCard shows "Add-on" on EVERY open table): a server (request_pos_refill, no record_sale) reads the open tables too, to pick the one to add add-ons to.
    const openStands = canSell || canRefill ? (await listOpenStands(tx, actor, at)).stands : null;
    const kitchenQueue = (await can(tx, actor, 'serve_pos_ticket', at))
      ? (await listKitchenQueue(tx, actor, input.stationId ? { ...at, stationId: input.stationId } : at)).tickets
      : null;
    const refillQueue = canRefill ? (await listRefillQueue(tx, actor, at)).tickets : null;
    // T-529: the open package tables, for a person who may ask for a refill or confirm heads.
    const refillTables = canRefill || (await can(tx, actor, 'confirm_pos_heads', at)) ? (await listRefillableTables(tx, actor, at)).tables : null;
    // T-681 S3: the cashier's list of pending change requests, and the servers' badges (the write bumps state_version, so one poll shows it).
    const changeRequests: unknown[] | null = canSell ? await listPendingChangeRequests(tx, actor, at) : canRefill ? await listPendingChangeKinds(tx, actor, at) : null;
    // T-654 S2: the store's sold-out marks of today, so every tablet greys the item within one poll (the mark bumps state_version).
    const soldToday = canSell || canRefill ? await soldOutToday(tx, actor.orgId, input.storeId) : null;
    return { status: 'ok', ...withSignals, body: { stateVersion: version, openStands, kitchenQueue, refillQueue, refillTables, changeRequests, soldOut: soldToday?.marks ?? null, soldOutDate: soldToday?.businessDate ?? null } };
  });
}

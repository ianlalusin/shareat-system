/**
 * T-524 R3-R5 - seating, ordering, heads, refills, kitchen. docs/tasks/524-pos-v2-domain.md.
 *
 * Every write: authorize FIRST (the store is an explicit input, never the actor's), then R1 (switch on, tablet belongs to the store), then the
 * rule, then the rows, the audit row and ONE bump of `pos_stores.state_version`. Price, name, kind and kitchen station of a line come from the
 * server's menu (`loadStoreMenu` at the line's device time), never from the device. Every create is idempotent by the device's uuid: the same id
 * with the same content writes nothing; with different content it is refused.
 */
import { randomUUID } from 'node:crypto';
import { add, compare, money, ZERO, type Money } from '@shareat/core/money';
import { authorize, can, type Actor } from '@shareat/auth';
import { dinerOrdersRepo, menuRepo, posV2Repo, type Tx } from '@shareat/db';
import { isUniqueViolation as pgIsUniqueViolation } from '@shareat/db/pg-error';
import { standLabel } from './stand-label';
import { onlineChoicesSuffice, pendingForVoid, soldOnlineItem, soldOnlineOffer } from './rules-leaf';
import { toBusinessDate } from '@shareat/core/datetime';
import { readRefillSideMax } from '../business-rules/pos-rules';
import { refillLineName } from './refill-text';
import { packageAllows, packageFlavours, type FlavourRef } from './refill-flavours';
import { refuse, gone, RefusalError } from '../shared/refusal';
import { assertFieldRules } from '../shared/field-rules-assert';
import { POS_HEADS_CORRECTION_RULES, POS_LINE_NOTE_RULES, POS_REASON_RULES, POS_SEATING_RULES } from '../field-rules/pos';
import { loadStoreMenuWithVersions } from '../menu/load-store-menu';
import type { ProjectedItem, ProjectedStoreMenu, ProjectedVariant } from '../menu/project';
import {
  audit,
  billedHeads,
  capacityOf,
  deviceTime,
  loadLiveLines,
  recordedDifferently,
  requireContext,
  requireStoreScope,
  type PendingOrders,
  uuidInput,
  uuidv5,
  wholeNumber,
  type PosDeps,
} from './shared';
import { gateLineAction, type LineApprovalInput } from './line-approval';
import { postSaleApprover } from './tender-correction';
import { isSoldOut, soldOutSentence, soldOutToday } from './sold-out';
import { freeVouchersForLines } from '../vouchers/free';
import { readPartySizeMax } from '../business-rules/pos-rules';
import { cleanSeatingCounts, seatingRaw, seatingText, type SeatingInput } from './seating';

type SessionRow = posV2Repo.TableSessionRow;

export interface LineInput {
  lineId: string;
  menuItemId: string;
  variantId?: string;
  qty: number;
  note?: string;
  addedAtDevice: string | Date;
  /** Chosen option values: each adds the store's price delta to the unit price (ruling 9). */
  optionValueIds?: string[];
}

/** T-723: the caps on one order line and on one request, ONE copy: staff (addLines, requestRefill) and a diner's phone are held to the same two numbers. */
export const LINE_QTY_MAX = 999;
export const LINES_PER_ORDER_MAX = 100;
const EXTRA_HEADS = 'extra-heads';
/** T-741 S2: the most guests one table can hold is the business rule `pos.party_size_max` (default 200, the ceiling of every heads CHECK), read for today's business date. */
const headsMax = (tx: Tx, orgId: string): Promise<number> => readPartySizeMax(tx, orgId, toBusinessDate(new Date()));
/** T-672 S3: a refill request queued on a tablet before a side became a meat is still honoured for this long (the item's kind is not versioned by time, so we cannot ask what it was when the tablet queued it). */
const KIND_FLIP_GRACE_SECONDS = 10 * 60;

function assertOpen(s: SessionRow): void {
  if (s.status !== 'open') throw refuse(`pos: session is ${s.status}`, s.status === 'paid' ? 'This table is already paid.' : 'This table was voided.');
}
export async function lockOpenSession(tx: Tx, orgId: string, storeId: string, sessionId: string): Promise<SessionRow> {
  const s = await posV2Repo.lockSession(tx, orgId, storeId, sessionId);
  if (!s) throw gone(`pos: table session ${sessionId} not found`, 'table');
  assertOpen(s);
  return s;
}

// ---------------------------------------------------------------------------------------------------------------------
// The server's menu prices a line (R4)
// ---------------------------------------------------------------------------------------------------------------------
/** The menu at one instant, with (T-565) the daypart window version each dayparted store offer was judged by: windows as they stood at that instant. */
type MenuAsOf = Awaited<ReturnType<typeof loadStoreMenuWithVersions>>;
class MenuAt {
  private readonly cache = new Map<number, MenuAsOf>();
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly storeId: string,
  ) {}
  async at(when: Date): Promise<MenuAsOf> {
    let m = this.cache.get(when.getTime());
    if (!m) {
      m = await loadStoreMenuWithVersions(this.tx, this.orgId, this.storeId, when);
      this.cache.set(when.getTime(), m);
    }
    return m;
  }
}

type PriceChannel = SessionRow['priceChannel'];
export const notSoldOnline = () => refuse('pos: not sold online', 'This item is not sold online.');

/** The menu's answer for one item at one time: the item, its variant and the channel's offer, or a plain refusal. An online session sells à la carte items only. */
export function offerFor(menu: ProjectedStoreMenu, itemId: string, variantId: string | undefined, channel: PriceChannel = 'store') {
  const item = menu.menu.items.find((i) => i.id === itemId);
  if (!item) {
    const off = menu.menu.notOnPos.find((n) => n.itemId === itemId);
    if (off) throw refuse('pos: item has no kitchen station', `${off.name} has no kitchen station yet, so it cannot be ordered on the POS.`);
    if (channel === 'online') throw notSoldOnline();
    throw refuse('pos: item not on the store menu', 'That item is not on this store\'s menu.');
  }
  const variant: ProjectedVariant | undefined = variantId ? item.variants.find((v) => v.id === variantId) : item.variants.find((v) => v.isDefault) ?? item.variants[0];
  if (channel === 'online' && (!soldOnlineItem(item) || !variant)) throw notSoldOnline();
  if (!variant) throw refuse('pos: variant not on the menu', `${item.name} does not come in that size.`);
  const offer = variant.channels[channel];
  if (channel === 'online' && !soldOnlineOffer(offer)) throw notSoldOnline();
  if (!offer.orderable) {
    if (offer.notOffered === 'outside_hours') {
      throw refuse('pos: outside hours', `${item.name} is not served at this hour${offer.availableFrom ? `. It opens at ${offer.availableFrom}` : ''}.`);
    }
    throw refuse('pos: not offered', `${item.name} is not on sale at this store right now.`);
  }
  if (item.stationId === null) throw refuse('pos: item has no kitchen station', `${item.name} has no kitchen station yet, so it cannot be ordered on the POS.`);
  return { item, variant, offer };
}

function optionDelta(item: ProjectedItem, variant: ProjectedVariant, chosen: readonly string[] | undefined, channel: PriceChannel = 'store'): { delta: Money; names: string[] } {
  // As the shop menu: a required group without enough choices sold online means the item is not sold online.
  if (channel === 'online' && !onlineChoicesSuffice(variant.optionGroups)) throw notSoldOnline();
  let delta = money('0');
  const names: string[] = [];
  const perGroup = new Map<string, number>();
  for (const id of new Set(chosen ?? [])) {
    const group = variant.optionGroups.find((g) => g.values.some((v) => v.id === id));
    const value = group?.values.find((v) => v.id === id);
    if (channel === 'online' && !value?.channels.online.orderable) throw notSoldOnline();
    if (!group || !value) throw refuse('pos: option not on the item', `That choice is not available for ${item.name}.`);
    const offer = value.channels[channel];
    if (!offer.orderable) throw refuse('pos: option not offered', `${value.name} is not available at this store.`);
    const n = (perGroup.get(group.id) ?? 0) + 1;
    perGroup.set(group.id, n);
    if (n > group.maxSelections || (group.selectionMode === 'single' && n > 1)) {
      throw refuse('pos: too many options', `${group.name}: too many choices for ${item.name}.`);
    }
    delta = add(delta, money(offer.priceDelta));
    names.push(value.name);
  }
  // T-552 (audit P-003): every group the variant offers is judged, not only the ones the line chose from. Same rule as the screen's isOptionChoiceValid,
  // so a required group with no orderable value is refused here exactly as the screen cannot satisfy it.
  for (const group of variant.optionGroups) {
    if (group.minSelections > (perGroup.get(group.id) ?? 0)) {
      throw refuse('pos: option required', `${group.name}: choose at least ${group.minSelections} for ${item.name}.`);
    }
  }
  return { delta, names };
}

/** The name stored on a line (and printed on the outage slip): the item, then its size, then the chosen options. */
export const lineName = (item: ProjectedItem, variant: ProjectedVariant, names: readonly string[]): string =>
  `${item.name}${variant.label ? ` - ${variant.label}` : ''}${names.length ? ` + ${names.join(', ')}` : ''}`;

/**
 * T-566: a refill carries at most ONE flavour (an option value of the meat's variant), required when a group with a flavour on sale has `minSelections` above 0
 * (v1 `requiresFlavor`). The allowed / on-sale / group-max rules are `optionDelta`'s; only its sentence is v1's. The refill is free: the delta is dropped.
 */
function refillFlavour(item: ProjectedItem, variant: ProjectedVariant, chosen: readonly string[] | undefined, pkg: readonly FlavourRef[]): string[] {
  const ids = [...new Set(chosen ?? [])];
  if (ids.length > 1) throw refuse('pos: one flavour per refill', `Choose one flavour for ${item.name}.`);
  // T-670 S4 (Ian, 2 Dec 2026: "Only flavours the package allows"): what a refill offers is the meat's own flavours that the table's package also allows. A package with NO flavour links = no limit (v1; BOSS audit ruling): the meat's own flavours.
  if (ids.length === 0) {
    if (variant.optionGroups.some((g) => g.minSelections > 0 && g.values.some((v) => v.channels.store.orderable && packageAllows(pkg, v)))) throw refuse('pos: flavour required', `Choose a flavour for ${item.name}.`);
    return [];
  }
  const asked = variant.optionGroups.flatMap((g) => g.values).find((v) => v.id === ids[0]);
  if (asked !== undefined && !packageAllows(pkg, asked)) {
    throw refuse('pos: flavour not in the package', `${asked.name} is not one of the flavours this table's package allows.`);
  }
  try {
    optionDelta(item, variant, ids);
  } catch (e) {
    if (e instanceof RefusalError) throw refuse('pos: flavour not available', `That flavour is not available for ${item.name}.`);
    throw e;
  }
  return ids;
}

/**
 * Existing row for a device lineId: the same content is a replay (skip it); different content is refused. T-556: also the variant, the option set
 * (`choices`) and, for a bundle line, the head count: the line covers `bundleHeads` and the heads above it sit on the derived extra-heads row (`extraHeadsQty`).
 */
function sameLine(existing: posV2Repo.TableSessionLineRow, input: { sessionId: string; menuItemId: string; qty: number; note: string | null; choices: boolean; extraHeadsQty: number | null }): boolean {
  const heads = existing.bundleHeads; // a bundle line's qty is not the heads the device sent
  return (
    existing.sessionId === input.sessionId &&
    existing.menuItemId === input.menuItemId &&
    (existing.note ?? null) === input.note &&
    input.choices &&
    (heads !== null ? (input.qty > heads ? input.qty - heads : null) === input.extraHeadsQty : existing.qty === input.qty)
  );
}

/**
 * T-556/T-557: does a replayed line pick the variant and options the stored line was made with? A line with stored `optionValueIds` compares the sorted distinct id sets.
 * A legacy line (NULL, written before migration 0249) keeps its options only inside `name` (" + A, B"), so they are read from the menu at the line's device time (orderability ignored: a replay may come after a sell-out).
 * shortcut: legacy lines compare the option names in the order sent and as a name suffix, and an item the menu no longer lists is not checked; those lines cannot be backfilled.
 */
async function sameChoices(menus: MenuAt, at: Date, prior: posV2Repo.TableSessionLineRow, l: LineInput): Promise<boolean> {
  const item = (await menus.at(at)).menu.menu.items.find((i) => i.id === l.menuItemId);
  const variant = item && (l.variantId ? item.variants.find((v) => v.id === l.variantId) : item.variants.find((v) => v.isDefault) ?? item.variants[0]);
  if (prior.menuItemVariantId !== (variant?.id ?? l.variantId ?? prior.menuItemVariantId)) return false;
  if (prior.optionValueIds) {
    const want = [...new Set(l.optionValueIds ?? [])].sort();
    return want.length === prior.optionValueIds.length && want.every((id, i) => id === prior.optionValueIds![i]);
  }
  if (!variant) return !l.optionValueIds?.length;
  const all = variant.optionGroups.flatMap((g) => g.values);
  const names = [...new Set(l.optionValueIds ?? [])].map((id) => all.find((v) => v.id === id)?.name);
  if (names.includes(undefined)) return false;
  const stored = prior.name.replace(/ \((up to \d+|extra head)\)$/, '');
  return names.length ? stored.endsWith(` + ${names.join(', ')}`) : !all.some((v) => stored.endsWith(` + ${v.name}`) || stored.endsWith(`, ${v.name}`));
}

function checkLineShape(l: LineInput): { lineId: string; qty: number; note: string | null; at: Date } {
  const lineId = uuidInput(l.lineId, 'The line id');
  const qty = wholeNumber(l.qty, { what: 'The quantity', min: 1, max: LINE_QTY_MAX });
  const note = assertFieldRules(POS_LINE_NOTE_RULES, { note: l.note ?? '' }).note ?? null;
  return { lineId, qty, note, at: deviceTime(l.addedAtDevice, 'The time of the order') };
}

const PHONE_NO_PRICE = 'This item has no price set, so it cannot be added from a phone. Ask at the till.';
const PHONE_NO_PACKAGE = 'A package is sold at the till. A phone adds add-ons only.';
const ONE_PACKAGE = 'This table already has a package. A server can ask to change it.';
const PACKAGE_BY_REQUEST = 'A server asks for a package change on the Server tab.';

/**
 * R4: prices and writes the new lines of one session (the session is already locked and open). A package line's input qty is the HEADS; a
 * "(up to N)" bundle becomes one line qty 1 at the bundle amount plus, above N heads, a second line at the extra-head amount whose id is
 * derived from the first (ruling 3), so a replay makes the same id. Returns how many session lines were written (0 = a full replay).
 */
async function writeLines(tx: Tx, actor: Actor, ctx: { storeId: string; pairingId: string | null }, session: SessionRow, lines: LineInput[], addOnsOnly = false): Promise<{ written: posV2Repo.NewSessionLine[]; inputs: number }> {
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > LINES_PER_ORDER_MAX) throw refuse('pos: bad line count', `Add between 1 and ${LINES_PER_ORDER_MAX} lines at a time.`);
  const menus = new MenuAt(tx, actor.orgId, ctx.storeId);
  const shaped = lines.map((l) => ({ l, ...checkLineShape(l) }));
  if (new Set(shaped.map((s) => s.lineId)).size !== shaped.length) throw refuse('pos: duplicate line id', 'The same line was sent twice.');
  const existing = new Map((await posV2Repo.getLinesByIds(tx, actor.orgId, ctx.storeId, shaped.map((s) => s.lineId))).map((r) => [r.id, r]));
  const written: posV2Repo.NewSessionLine[] = [];
  let fresh = 0;
  let newPackages = 0;
  let hasPackage: boolean | undefined;
  const tableHasPackage = async (): Promise<boolean> => (hasPackage ??= (await loadLiveLines(tx, actor.orgId, ctx.storeId, session.id)).some((l) => l.kind === 'package'));
  // T-654 S2: what the store had marked sold out AT THE MOMENT OF EACH LINE (its own device time), read once per distinct moment (and only for a line that is new).
  const soldAt = new Map<number, Awaited<ReturnType<typeof soldOutToday>>>();
  for (const s of shaped) {
    const prior = existing.get(s.lineId);
    if (prior) {
      const extra = prior.bundleHeads !== null ? await posV2Repo.getLine(tx, actor.orgId, ctx.storeId, uuidv5(EXTRA_HEADS, s.lineId)) : undefined;
      const choices = await sameChoices(menus, s.at, prior, s.l);
      if (!sameLine(prior, { sessionId: session.id, menuItemId: s.l.menuItemId, qty: s.qty, note: s.note, choices, extraHeadsQty: extra?.qty ?? null })) throw recordedDifferently();
      continue;
    }
    fresh++;
    const asOf = await menus.at(s.at);
    const { item, variant, offer } = offerFor(asOf.menu, s.l.menuItemId, s.l.variantId, session.priceChannel);
    // T-654 S2: sold out today at this store (the whole item, or this size): refused here, so a tablet with a stale menu cannot sell it. The tablet greys it from the state poll.
    // judged at the line's own time (`s.at`): an offline sale made before the mark and replayed after it still lands, on its own day; a sale after the mark is refused
    let sold = soldAt.get(s.at.getTime());
    if (!sold) soldAt.set(s.at.getTime(), (sold = await soldOutToday(tx, actor.orgId, ctx.storeId, undefined, s.at)));
    if (isSoldOut(sold.marks, item.id, variant.id)) throw refuse('pos: sold out today', soldOutSentence(item.name));
    if (item.itemType === 'refill') throw refuse('pos: refill via addLines', `${item.name} is a refill: ask for it from the refill screen.`);
    // T-671 S5: a server's phone (no `record_sale`) adds add-ons only - a package is sold at the till (v1's AddonsPOSModal lists no packages).
    if (item.itemType === 'package' && addOnsOnly) throw refuse('pos: package on a phone', PHONE_NO_PACKAGE);
    if (item.itemType === 'package' && session.mode !== 'dine_in') throw refuse('pos: package on take-out', 'A package can only be sold to a table, not take-out.');
    // T-670 S5 (Ian, 2 Dec 2026: "only 1 package is allowed per table also"): a table carries ONE package. A second package, or another variant of it, is refused whoever adds it
    // (cashier, server phone, lobby seat, a replayed outbox): this one function writes them all. A package line already cancelled (voided) does not count.
    if (item.itemType === 'package') {
      if (newPackages > 0 || (await tableHasPackage())) throw refuse('pos: one package per table', ONE_PACKAGE);
      newPackages++;
    }
    if (offer.amount === null) throw refuse('pos: no amount', `${item.name} has no price here yet.`);
    const { delta, names } = optionDelta(item, variant, s.l.optionValueIds, session.priceChannel);
    const base = lineName(item, variant, names);
    const common = {
      orgId: actor.orgId,
      storeId: ctx.storeId,
      sessionId: session.id,
      menuItemId: item.id,
      menuItemVariantId: variant.id,
      kitchenStationId: item.stationId,
      daypartVersionId: session.priceChannel === 'store' ? asOf.versionOfVariant.get(variant.id) ?? null : null,
      note: s.note,
      bundleHeads: null as number | null,
      optionValueIds: [...new Set(s.l.optionValueIds ?? [])].sort(),
      addedBy: actor.personId,
      addedOnPairingId: ctx.pairingId,
      addedAtDevice: s.at,
    };
    if (item.itemType === 'package') {
      const unit = add(money(offer.amount), delta);
      if (offer.bundleHeads !== null && offer.bundleHeads > 1) {
        written.push({ ...common, id: s.lineId, kind: 'package', name: `${base} (up to ${offer.bundleHeads})`, qty: 1, unitPrice: unit, bundleHeads: offer.bundleHeads });
        if (s.qty > offer.bundleHeads) {
          if (offer.extraHeadAmount === null) throw refuse('pos: no extra-head amount', `${item.name} has no price for extra heads here yet.`);
          written.push({ ...common, id: uuidv5(EXTRA_HEADS, s.lineId), kind: 'package', name: `${base} (extra head)`, qty: s.qty - offer.bundleHeads, unitPrice: money(offer.extraHeadAmount) });
        }
      } else {
        written.push({ ...common, id: s.lineId, kind: 'package', name: base, qty: s.qty, unitPrice: unit });
      }
    } else {
      const unit = add(money(offer.amount), delta);
      // T-671 S5: v1's add-on modal refuses a price of 0 or less; so does the server phone (the tablet outbox replays through here too).
      if (addOnsOnly && compare(unit, ZERO) <= 0) throw refuse('pos: add-on without a price', PHONE_NO_PRICE);
      written.push({ ...common, id: s.lineId, kind: 'item', name: base, qty: s.qty, unitPrice: unit });
    }
  }
  await posV2Repo.insertLines(tx, written);
  return { written, inputs: fresh };
}

const lineAudit = (written: posV2Repo.NewSessionLine[]) =>
  written.map((l) => ({ lineId: l.id, kind: l.kind, qty: l.qty, unitPrice: l.unitPrice, stationId: l.kitchenStationId }));

// ---------------------------------------------------------------------------------------------------------------------
// R3 openStand
// ---------------------------------------------------------------------------------------------------------------------
export interface OpenStandInput extends SeatingInput {
  storeId: string;
  pairingId: string | null;
  sessionId: string;
  mode: 'dine_in' | 'take_out';
  standId?: string;
  headsCashier: number;
  openedAtDevice: string | Date;
  lines?: LineInput[];
  /** Only the server's website-order path sets this; the tablet's outbox schema refuses the key. */
  priceChannel?: PriceChannel;
}

export async function openStand(tx: Tx, actor: Actor, input: OpenStandInput): Promise<{ wrote: boolean; sessionId: string }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, false);
  const sessionId = uuidInput(input.sessionId, 'The table id');
  if (input.mode !== 'dine_in' && input.mode !== 'take_out') throw refuse('pos: bad mode', 'Choose dine-in or take-out.');
  const at = deviceTime(input.openedAtDevice, 'The opening time');
  const heads = wholeNumber(input.headsCashier, { what: 'The number of guests', min: input.mode === 'dine_in' ? 1 : 0, max: await headsMax(tx, actor.orgId) });
  if (input.mode === 'take_out' && input.standId) throw refuse('pos: take-out with a stand', 'A take-out order has no stand.');
  if (input.mode === 'dine_in' && !input.standId) throw refuse('pos: dine-in without a stand', 'Choose the stand for this table.');
  const standId = input.mode === 'dine_in' ? uuidInput(input.standId, 'The stand') : null;
  const seating = { ...seatingText(assertFieldRules(POS_SEATING_RULES, seatingRaw(input))), seatingCounts: cleanSeatingCounts(input.seatingCounts) };

  const prior = await posV2Repo.getTableSession(tx, actor.orgId, input.storeId, sessionId);
  if (prior) {
    if (prior.mode === input.mode && prior.standId === standId && prior.headsCashier === heads) return { wrote: false, sessionId };
    throw recordedDifferently();
  }
  if (standId) {
    const stand = await posV2Repo.getStand(tx, actor.orgId, input.storeId, standId);
    if (!stand) throw gone(`pos: stand ${standId} not found`, 'stand');
    if (stand.status !== 'active') throw refuse('pos: stand retired', `${standLabel(stand)} is not in use any more.`);
    const busy = (await posV2Repo.listOpenSessions(tx, actor.orgId, input.storeId)).some((s) => s.standId === standId);
    if (busy) throw refuse('pos: stand in use', `${standLabel(stand)} is already in use.`);
  }
  try {
    await posV2Repo.insertSession(tx, { id: sessionId, orgId: actor.orgId, storeId: input.storeId, standId, mode: input.mode, headsCashier: heads, openedBy: actor.personId, openedAtDevice: at, openedOnPairingId: pairingId!, priceChannel: input.priceChannel ?? 'store', ...seating });
  } catch (err) {
    if (isUniqueViolation(err, 'table_sessions_one_open_per_stand_key')) throw refuse('pos: stand in use (race)', 'That stand is already in use.');
    throw err;
  }
  await audit(tx, actor, 'pos.stand_opened', { storeId: input.storeId, entityId: sessionId, pairingId, at, after: { mode: input.mode, standId, heads } });
  if (input.lines && input.lines.length > 0) {
    const session = (await posV2Repo.getTableSession(tx, actor.orgId, input.storeId, sessionId))!;
    const { written } = await writeLines(tx, actor, { storeId: input.storeId, pairingId }, session, input.lines);
    await audit(tx, actor, 'pos.lines_added', { storeId: input.storeId, entityId: sessionId, pairingId, at, after: { lines: lineAudit(written) } });
  }
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true, sessionId };
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  return pgIsUniqueViolation(err, constraint);
}
export { isUniqueViolation };

// ---------------------------------------------------------------------------------------------------------------------
// R4 addLines (phone ok)
// ---------------------------------------------------------------------------------------------------------------------
export async function addLines(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; sessionId: string; lines: LineInput[] }): Promise<{ wrote: boolean }> {
  // T-671 S5: `record_sale` (the till), or - for a server's phone - `request_pos_refill` (the Server position's right), which adds ADD-ONS only, never a package.
  const addOnsOnly = !(await can(tx, actor, 'record_sale', { storeId: input.storeId }));
  await authorize(tx, actor, addOnsOnly ? 'request_pos_refill' : 'record_sale', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, true);
  const sessionId = uuidInput(input.sessionId, 'The table id');
  const session = await posV2Repo.lockSession(tx, actor.orgId, input.storeId, sessionId);
  if (!session) throw gone(`pos: table session ${sessionId} not found`, 'table');
  // A full replay of lines already recorded is answered before the session's state is judged (the table may have been paid since).
  const known = await posV2Repo.getLinesByIds(tx, actor.orgId, input.storeId, (input.lines ?? []).map((l) => String(l.lineId)));
  if (known.length === (input.lines ?? []).length && known.length > 0) {
    await writeLines(tx, actor, { storeId: input.storeId, pairingId }, session, input.lines, addOnsOnly); // checks sameness only; nothing fresh to write
    return { wrote: false };
  }
  assertOpen(session);
  const { written, inputs } = await writeLines(tx, actor, { storeId: input.storeId, pairingId }, session, input.lines, addOnsOnly);
  if (inputs === 0) return { wrote: false };
  const at = deviceTime(input.lines[0]!.addedAtDevice, 'The time of the order');
  // A stale or offline tablet sends fewer guests than the table is billed for. The difference is ADDED, so the line its later events name stays.
  const billed = billedHeads(session.headsCashier, session.headsServer);
  const covered = written.filter((l) => l.kind === 'package').reduce((a, l) => a + (l.bundleHeads ?? l.qty), 0);
  const raised = covered > 0 && covered < billed;
  if (raised) await followHeads(tx, actor, { storeId: input.storeId, pairingId }, session, covered, billed, at, { keepLines: true });
  await audit(tx, actor, 'pos.lines_added', { storeId: input.storeId, entityId: sessionId, pairingId, at, after: { lines: lineAudit(written), ...(raised ? { guestsRaisedTo: billed } : {}) } });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// R5 heads - and the package line that follows them
// ---------------------------------------------------------------------------------------------------------------------
const PACKAGE_SERVED = 'The package was already served. Void the table or keep the guest count.';
const DISCOUNT_COVERS_TOO_MANY = 'A discount covers more guests than would be left. Remove it first.';

/** T-800: asks for the manager's approval of a lower guest count after serving and answers who approved. Only approving a server's request passes it; every other caller keeps the refusal. */
export type ApproveLower = () => Promise<string>;
/** What such a lowering did, for the audit row. */
interface Lowered {
  approvedBy: string;
  takenOff: { lineId: string; qty: number }[];
}

/**
 * T-527b: lines are ordered by (addedAtDevice, addedAt, id) in the database and (addedAtDevice, id) on the tablet. A re-made head line keeps the replaced line's
 * addedAtDevice and addedAt, and, when that id is a device UUIDv7 (millisecond + counter), keeps its leading part too, so it stays in the same place among lines of the same event.
 */
function sameSpotId(old: string): string | undefined {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/i.test(old) ? old.slice(0, 18).toLowerCase() + randomUUID().slice(18) : undefined;
}

/**
 * The billed heads changed from `before` to `after`. The package line(s) follow (rulings 1 and 2): nothing served - the queued package lines are
 * cancelled (their discounts removed with them) and re-made at the new heads at the SAME prices. Once any of the package is served (T-800) the lines stay and nothing goes to the kitchen:
 * units still waiting are marked served; an INCREASE never needs a manager and writes an already-served line for what the lines do not cover yet (nothing inside a bundle); a DECREASE below what
 * the lines cover needs `approveLower` (refused without it) and takes units no discount
 * covers off the bill, newest line first. A bundle line is never touched: only its extra heads come off. `keepLines` adds the difference without re-making.
 */
async function followHeads(tx: Tx, actor: Actor, ctx: { storeId: string; pairingId: string | null }, session: SessionRow, before: number, after: number, at: Date, o: { keepLines?: boolean; approveLower?: ApproveLower } = {}): Promise<Lowered | null> {
  if (before === after) return null;
  const live = await loadLiveLines(tx, actor.orgId, ctx.storeId, session.id);
  const pkg = live.filter((l) => l.kind === 'package');
  if (pkg.length === 0) return null;
  if (new Set(pkg.map((l) => l.menuItemVariantId)).size > 1) {
    throw refuse('pos: several packages', 'This table has more than one package. Void the table or keep the guest count.');
  }
  const covered = pkg.reduce((a, l) => a + (l.bundleHeads ?? l.qty), 0);
  const served = pkg.some((l) => l.kitchenStatus === 'served' || l.servedQty > 0);
  const lower = served && after < covered && after < before;
  if (lower && !o.approveLower) throw refuse('pos: package served, heads decreased', PACKAGE_SERVED);
  // Audit F2: seniors and PWDs on the package are guests at the table: never more of them than the new heads.
  const statutoryOnPackage = pkg.flatMap((l) => l.discounts).filter((d) => d.kind === 'senior' || d.kind === 'pwd').reduce((a, d) => a + d.qty, 0);
  if (after < before && statutoryOnPackage > after) {
    throw refuse('pos: more seniors than the new heads', 'Remove a senior/PWD discount first: there would be more senior/PWD guests than heads.');
  }

  // The template: the head price (a per-head line) or the bundle with its extra-head price.
  const bundle = pkg.find((l) => l.bundleHeads !== null && l.bundleHeads > 1);
  const perHead = pkg.find((l) => l.bundleHeads === null);
  let extraUnit: string | null = null;
  /** T-565: when the extra-head price is read from the menu now, the window version of THAT read (price and version from one window); undefined = copy the template line's. */
  let extraVersion: string | null | undefined;
  if (bundle) {
    extraUnit = perHead?.unitPrice ?? null; // in a bundle session the other package lines (no bundle_heads) are the extra-head lines
    if (extraUnit === null && after > bundle.bundleHeads!) {
      const m = await loadStoreMenuWithVersions(tx, actor.orgId, ctx.storeId, at);
      const offer = m.menu.menu.items.flatMap((i) => i.variants).find((v) => v.id === bundle.menuItemVariantId)?.channels.store;
      extraVersion = (bundle.menuItemVariantId ? m.versionOfVariant.get(bundle.menuItemVariantId) : undefined) ?? null;
      extraUnit = offer && offer.orderable ? offer.extraHeadAmount : null;
      if (extraUnit === null) throw refuse('pos: no extra-head amount', 'There is no price for extra heads here yet.');
    }
  }
  const mk = (from: (typeof pkg)[number], qty: number, unit: Money, name: string, id?: string, place?: { id: string; addedAtDevice: Date }): posV2Repo.NewSessionLine => ({
    id: id ?? randomUUID(),
    orgId: actor.orgId,
    storeId: ctx.storeId,
    sessionId: session.id,
    kind: 'package',
    menuItemId: from.menuItemId,
    menuItemVariantId: from.menuItemVariantId,
    name,
    qty,
    unitPrice: unit,
    bundleHeads: null,
    optionValueIds: from.optionValueIds,
    kitchenStationId: from.kitchenStationId,
    daypartVersionId: from.daypartVersionId, // a re-made head line keeps the window it was first judged by
    note: from.note,
    addedBy: actor.personId,
    addedOnPairingId: ctx.pairingId,
    addedAtDevice: place?.addedAtDevice ?? at,
    ...(place ? { addedAtFromLineId: place.id } : {}), // exact, in SQL: a Date would cut the microseconds
  });
  const extraName = bundle ? `${bundle.name} - extra head` : '';
  const extraLine = (from: (typeof pkg)[number], qty: number): posV2Repo.NewSessionLine => ({
    ...mk(from, qty, money(extraUnit!), extraName),
    daypartVersionId: extraVersion === undefined ? from.daypartVersionId : extraVersion,
  });
  const fresh: posV2Repo.NewSessionLine[] = [];
  let cancelled: string[] = [];
  let lowered: Lowered | null = null;
  if (!served && !o.keepLines) {
    // Re-make: a per-head line is replaced whole; a bundle line stays (its price covers N heads) and only the extra-head line follows.
    cancelled = pkg.filter((l) => l.id !== bundle?.id).map((l) => l.id);
    if (bundle) {
      if (after > bundle.bundleHeads!) fresh.push(extraLine(bundle, after - bundle.bundleHeads!));
    } else {
      // T-527b: the re-made head line keeps the replaced line's place in the order (addedAtDevice, addedAt, id), so the table's list does not reshuffle.
      fresh.push(mk(perHead!, after, money(perHead!.unitPrice), perHead!.name, sameSpotId(perHead!.id), perHead!));
    }
  } else {
    const takes: { lineId: string; qty: number; charged: number }[] = [];
    let by = actor.personId;
    if (lower) {
      const droppable = pkg.filter((l) => l.id !== bundle?.id).reverse(); // newest first
      let left = bundle ? Math.min(covered - after, droppable.reduce((a, l) => a + l.qty, 0)) : covered - after;
      for (const l of droppable) {
        const take = Math.min(left, l.qty - l.discounts.reduce((a, d) => a + d.qty, 0));
        if (take <= 0) continue;
        takes.push({ lineId: l.id, qty: take, charged: l.qty });
        left -= take;
      }
      if (left > 0) throw refuse('pos: discount covers more guests than would be left', DISCOUNT_COVERS_TOO_MANY);
      by = await o.approveLower!();
      lowered = { approvedBy: by, takenOff: takes.map(({ lineId, qty }) => ({ lineId, qty })) };
    }
    if (served) {
      for (const line of await posV2Repo.listQueuedLinesOfSession(tx, actor.orgId, ctx.storeId, session.id, { forUpdate: true })) {
        if (line.kind === 'package' && toServe(line) > 0) await writeServe(tx, actor, { storeId: ctx.storeId, pairingId: ctx.pairingId, line, at, qty: toServe(line), via: 'count_change', by });
      }
    }
    if (!(await posV2Repo.takeOffLines(tx, actor.orgId, ctx.storeId, takes))) throw refuse('pos: package line changed while taking off', 'This table changed. Try again.');
    const diff = after - covered;
    if (diff > 0) {
      const extra = bundle ? extraLine(bundle, diff) : mk(perHead!, diff, money(perHead!.unitPrice), perHead!.name);
      fresh.push(served ? { ...extra, servedBy: by } : extra);
    }
  }
  const toRemove = live.filter((l) => cancelled.includes(l.id)).flatMap((l) => l.discounts.map((d) => d.id));
  await posV2Repo.removeLineDiscounts(tx, actor.orgId, ctx.storeId, toRemove, actor.personId, at);
  await posV2Repo.markLinesCancelled(tx, actor.orgId, ctx.storeId, cancelled);
  await posV2Repo.insertLines(tx, fresh);
  return lowered;
}

async function changeHeads(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; sessionId: string },
  pairingId: string | null,
  change: { headsCashier?: number; headsServer?: number; headsConfirmedAt?: Date; headsConfirmedBy?: string },
  extraAfter: Record<string, unknown> = {},
  approveLower?: ApproveLower,
): Promise<{ wrote: boolean }> {
  const sessionId = uuidInput(input.sessionId, 'The table id');
  const session = await lockOpenSession(tx, actor.orgId, input.storeId, sessionId);
  const before = billedHeads(session.headsCashier, session.headsServer);
  const next = { headsCashier: change.headsCashier ?? session.headsCashier, headsServer: change.headsServer ?? session.headsServer };
  if (next.headsCashier === session.headsCashier && next.headsServer === session.headsServer) return { wrote: false };
  const after = billedHeads(next.headsCashier, next.headsServer);
  const at = new Date();
  const lowered = await followHeads(tx, actor, { storeId: input.storeId, pairingId }, session, before, after, at, approveLower ? { approveLower } : {});
  await posV2Repo.setSessionHeads(tx, actor.orgId, input.storeId, sessionId, change);
  await audit(tx, actor, 'pos.heads_changed', {
    storeId: input.storeId, entityId: sessionId, pairingId, at,
    before: { headsCashier: session.headsCashier, headsServer: session.headsServer, billed: before },
    after: { headsCashier: next.headsCashier, headsServer: next.headsServer, billed: after, ...extraAfter, ...lowered },
  });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true };
}

export async function confirmHeads(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; sessionId: string; headsServer: number }): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'confirm_pos_heads', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, true);
  const headsServer = wholeNumber(input.headsServer, { what: 'The number of guests', min: 1, max: await headsMax(tx, actor.orgId) });
  // T-681 S2 (v1's `guestCountVerifyLocked`): the server's FIRST count is direct; after that it is locked, so a server cannot keep raising the bill. The same number again is a safe replay (a lost answer, sent twice).
  const sessionId = uuidInput(input.sessionId, 'The table id');
  const session = await posV2Repo.lockSession(tx, actor.orgId, input.storeId, sessionId);
  if (!session) throw gone(`pos: table session ${sessionId} not found`, 'table');
  // T-681 M2: a lost answer sent again AFTER the table was paid or voided still finds the same number: "already counted", not an error.
  if (session.headsServer !== null && session.headsServer === headsServer) return { wrote: false };
  assertOpen(session);
  if (session.headsServer !== null) {
    throw refuse('confirmHeads: the count is already confirmed.', 'This table has already been counted. Tap Request change.');
  }
  return changeHeads(tx, actor, input, pairingId, {
    headsServer,
    ...(session.headsConfirmedAt === null ? { headsConfirmedAt: new Date(), headsConfirmedBy: actor.personId } : {}),
  });
}

/**
 * T-681 H1: corrects the guest count of a table a server has already counted (the count is locked to servers). Only approving a server's change request calls it. Needs
 * `record_sale` (the right that approves v1's change requests) and a reason of 8+ characters. It sets BOTH counts to the new number, so the billed heads (the higher count) may go UP or DOWN. Lowering
 * follows the same package rules as any heads change (`followHeads`): refused once the package is served below what it covers, and never fewer heads than senior/PWD discounts. Audited as
 * `pos.heads_changed` with before, after, the reason and who. A table nobody has counted is refused: use the manager unlock. The same number again is a no-op.
 * T-800: only with `approveLower` may the count go below what a served package charges.
 */
export async function correctHeads(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; sessionId: string; heads: number; reason: string }, o: { approveLower?: ApproveLower } = {}): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, true);
  const heads = wholeNumber(input.heads, { what: 'The number of guests', min: 1, max: await headsMax(tx, actor.orgId) });
  const { reason } = assertFieldRules(POS_HEADS_CORRECTION_RULES, { reason: input.reason });
  const session = await lockOpenSession(tx, actor.orgId, input.storeId, uuidInput(input.sessionId, 'The table id'));
  if (session.headsServer === null) throw refuse('correctHeads: not counted yet', 'No server has counted this table yet. Use the manager unlock, or wait for the count.');
  return changeHeads(tx, actor, input, pairingId, { headsCashier: heads, headsServer: heads }, { correction: true, reason, correctedBy: actor.personId }, o.approveLower);
}

/**
 * T-671 S1 (Ian: "Yes, exactly like v1"; the manager's way out is ours): unlock the bill of a table whose heads no server has counted. Needs `record_sale` and a reason, plus a manager's PIN unless
 * the signed-in person holds `approve_pos_correction` here (`postSaleApprover`; a wrong PIN is charged in its own transaction). Online only. It counts the table as confirmed at the cashier's number
 * (`headsServer = headsCashier`), so the billed heads (the higher count) do not change, and audits `pos.heads_unlocked` with the reason and who approved.
 */
export async function unlockHeads(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; sessionId: string; reason: string; approval?: { pin: string } }): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, true);
  const { reason } = assertFieldRules(POS_REASON_RULES, { reason: input.reason });
  const sessionId = uuidInput(input.sessionId, 'The table id');
  const session = await lockOpenSession(tx, actor.orgId, input.storeId, sessionId);
  if (session.headsServer !== null) return { wrote: false };
  const approverId = await postSaleApprover(tx, actor, input.storeId, input.approval?.pin);
  await posV2Repo.setSessionHeads(tx, actor.orgId, input.storeId, sessionId, { headsServer: session.headsCashier });
  await audit(tx, actor, 'pos.heads_unlocked', {
    storeId: input.storeId, entityId: sessionId, pairingId, at: new Date(),
    before: { headsCashier: session.headsCashier, headsServer: null },
    after: { headsServer: session.headsCashier, reason, approvedBy: approverId },
  });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// T-775 the cashier corrects the note and the customer while the table is open (last write wins). The counts are fixed once sent: extra rice is a refill.
// ---------------------------------------------------------------------------------------------------------------------
export async function setSessionDetails(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; pairingId: string | null; sessionId: string; seatingNote?: string; customerName?: string; customerTin?: string; customerAddress?: string; atDevice: string | Date },
): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, false);
  const sessionId = uuidInput(input.sessionId, 'The table id');
  const at = deviceTime(input.atDevice, 'The time of the change');
  const all = seatingText(assertFieldRules(POS_SEATING_RULES, seatingRaw(input)));
  const sent = (Object.keys(all) as (keyof typeof all)[]).filter((k) => input[k] !== undefined);
  if (sent.length === 0) return { wrote: false };
  const session = await lockOpenSession(tx, actor.orgId, input.storeId, sessionId);
  const changed = sent.filter((k) => all[k] !== session[k]);
  if (changed.length === 0) return { wrote: false };
  await posV2Repo.setSessionDetails(tx, actor.orgId, input.storeId, sessionId, Object.fromEntries(changed.map((k) => [k, all[k]])));
  // which fields changed, never their words (row 353: no name in the activity log)
  await audit(tx, actor, 'pos.session_details_set', { storeId: input.storeId, entityId: sessionId, pairingId, at, after: { changed } });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// R5 refills, serving, cancelling
// ---------------------------------------------------------------------------------------------------------------------
export async function requestRefill(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; pairingId: string | null; sessionId: string; lines: { lineId: string; menuItemId: string; qty: number; addedAtDevice: string | Date; optionValueIds?: string[]; /** T-670: an optional short note for the cook, per meat. */ note?: string }[] },
): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'request_pos_refill', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, true);
  const sessionId = uuidInput(input.sessionId, 'The table id');
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > LINES_PER_ORDER_MAX) throw refuse('pos: bad line count', `Ask for between 1 and ${LINES_PER_ORDER_MAX} refills at a time.`);
  const shaped = input.lines.map((l) => ({ l, ...checkLineShape(l) }));
  if (new Set(shaped.map((s) => s.l.menuItemId)).size !== shaped.length) throw refuse('pos: same meat twice', 'Each meat can be in a refill request only once.');
  const existing = new Map((await posV2Repo.getLinesByIds(tx, actor.orgId, input.storeId, shaped.map((s) => s.lineId))).map((r) => [r.id, r]));
  // T-566: the flavour is part of the content (NULL = a refill written before migration 0249, which had none).
  const sameFlavour = (a: readonly string[] | null | undefined, b: readonly string[] | undefined) => [...new Set(a ?? [])].sort().join() === [...new Set(b ?? [])].sort().join();
  const sameRefill = (s: (typeof shaped)[number], prior: posV2Repo.TableSessionLineRow) =>
    prior.sessionId === sessionId && prior.kind === 'refill' && prior.menuItemId === s.l.menuItemId && prior.qty === s.qty && (prior.note ?? null) === s.note && sameFlavour(prior.optionValueIds, s.l.optionValueIds);
  // Audit F6: a full replay is answered before the table's state is judged (it may have been paid since).
  if (shaped.every((s) => existing.has(s.lineId))) {
    if (shaped.some((s) => !sameRefill(s, existing.get(s.lineId)!))) throw recordedDifferently();
    return { wrote: false };
  }
  if ((await lockOpenSession(tx, actor.orgId, input.storeId, sessionId)).priceChannel === 'online') throw notSoldOnline();
  const live = await loadLiveLines(tx, actor.orgId, input.storeId, sessionId);
  const packageLines = live.filter((l) => l.kind === 'package');
  const packageVariants = new Set(packageLines.map((l) => l.menuItemVariantId));
  const menus = new MenuAt(tx, actor.orgId, input.storeId);
  const rows: posV2Repo.NewSessionLine[] = [];
  const soldRefillsAt = new Map<number, Awaited<ReturnType<typeof soldOutToday>>>();
  for (const s of shaped) {
    const prior = existing.get(s.lineId);
    if (prior) {
      if (!sameRefill(s, prior)) throw recordedDifferently();
      continue;
    }
    if (packageVariants.size === 0) throw refuse('pos: refill without a package', 'This table has no package to refill.');
    const asOf = await menus.at(s.at);
    const menu = asOf.menu;
    const allowed = new Set(menu.menu.items.flatMap((i) => i.variants).filter((v) => packageVariants.has(v.id)).flatMap((v) => v.refillItemIds));
    const { item, variant } = offerFor(menu, s.l.menuItemId, undefined);
    if (item.itemType !== 'refill' || !allowed.has(item.id)) throw refuse('pos: not a refill of the package', `${item.name} is not a refill of this table's package.`);
    // T-654 S2: a meat marked sold out today ("may pork po") cannot be asked for: refused here as well as greyed on the Refills screen.
    let soldRefills = soldRefillsAt.get(s.at.getTime());
    if (!soldRefills) soldRefillsAt.set(s.at.getTime(), (soldRefills = await soldOutToday(tx, actor.orgId, input.storeId, undefined, s.at)));
    if (isSoldOut(soldRefills.marks, item.id, variant.id)) throw refuse('pos: refill sold out today', soldOutSentence(item.name));
    // T-670 S1 (Ian, 1 Dec 2026: "Meats 1, sides keep a quantity"): a meat is ONE per request; a side is 1 up to the business rule pos.refill_side_max.
    if (item.refillIsSide === true) {
      const sideMax = await readRefillSideMax(tx, actor.orgId, toBusinessDate(s.at));
      if (s.qty > sideMax) throw refuse('pos: side over the limit', `${item.name}: ask for ${sideMax} or fewer at a time.`);
    } else if (s.qty !== 1 && !(await flippedToMeatRecently(tx, actor.orgId, item.id, s.qty, toBusinessDate(s.at)))) {
      throw refuse('pos: one per meat', `${item.name} is one refill per request. Ask again for another.`);
    }
    // T-670 S4: the flavours come from the table's package (a legacy session holding several uses the FIRST that lists this meat).
    const pkgVariant = packageLines.map((l) => menu.menu.items.flatMap((i) => i.variants).find((v) => v.id === l.menuItemVariantId)).find((v) => v !== undefined && v.refillItemIds.includes(item.id));
    const chosen = refillFlavour(item, variant, s.l.optionValueIds, packageFlavours(pkgVariant));
    const flavourNames = variant.optionGroups.flatMap((g) => g.values.filter((v) => chosen.includes(v.id)).map((v) => v.name));
    rows.push({
      id: s.lineId, orgId: actor.orgId, storeId: input.storeId, sessionId, kind: 'refill', menuItemId: item.id, menuItemVariantId: variant.id,
      name: refillLineName(item.name, flavourNames), qty: s.qty, unitPrice: money('0'), bundleHeads: null, optionValueIds: chosen.sort(), kitchenStationId: item.stationId, daypartVersionId: asOf.versionOfVariant.get(variant.id) ?? null, note: s.note, addedBy: actor.personId, addedOnPairingId: pairingId, addedAtDevice: s.at,
    });
  }
  if (rows.length === 0) return { wrote: false };
  await posV2Repo.insertLines(tx, rows);
  await audit(tx, actor, 'pos.refill_requested', { storeId: input.storeId, entityId: sessionId, pairingId, at: rows[0]!.addedAtDevice as Date, after: { lines: lineAudit(rows) } });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true };
}

/** Was this meat a SIDE a moment ago (an edit within the grace turned it into a meat) and is the quantity within the side limit? Then a request queued offline before the flip is let through. */
async function flippedToMeatRecently(tx: Tx, orgId: string, itemId: string, qty: number, businessDate: ReturnType<typeof toBusinessDate>): Promise<boolean> {
  if (!(await menuRepo.wasSideWithin(tx, orgId, itemId, KIND_FLIP_GRACE_SECONDS))) return false;
  return qty <= (await readRefillSideMax(tx, orgId, businessDate));
}

/** T-668: what is still to serve on a line. */
const toServe = (l: { qty: number; servedQty: number; cancelledQty: number }): number => l.qty - l.servedQty - l.cancelledQty;

/**
 * T-524 R5 + T-668: serve `qty` of a line (default: everything still to serve). Over-serving is refused in plain words; a line with nothing left to serve answers
 * `wrote: false` (a double tap, a replay). The line is served for good once served + cancelled reaches its qty.
 * T-800: a dine-in package is one group's one order: `qty` is ignored and every package line of that table and variant is served whole.
 */
export async function serveLine(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; lineId: string; servedAtDevice: string | Date; qty?: number }): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'serve_pos_ticket', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, true);
  const at = deviceTime(input.servedAtDevice, 'The serving time');
  let line = await posV2Repo.getLine(tx, actor.orgId, input.storeId, uuidInput(input.lineId, 'The line id'));
  if (!line) throw gone('pos: line not found', 'line');
  const session = line.kind === 'package' ? await posV2Repo.lockSession(tx, actor.orgId, input.storeId, line.sessionId) : undefined;
  // Read again: a swap may have cancelled the line while this waited for the table.
  if (session) line = (await posV2Repo.getLine(tx, actor.orgId, input.storeId, line.id))!;
  if (session?.mode === 'dine_in') {
    const variant = line.menuItemVariantId;
    const waiting = (await posV2Repo.listQueuedLinesOfSession(tx, actor.orgId, input.storeId, line.sessionId, { forUpdate: true })).filter((l) => l.kind === 'package' && l.menuItemVariantId === variant && toServe(l) > 0);
    // A count change may have re-made the line under a kitchen screen that has not polled yet: what now waits is served.
    if (waiting.length === 0 && line.kitchenStatus === 'cancelled') throw refuse('pos: line cancelled', 'That line was cancelled.');
    for (const l of waiting) await writeServe(tx, actor, { storeId: input.storeId, pairingId, line: l, at, qty: toServe(l) });
    return { wrote: waiting.length > 0 };
  }
  if (line.kitchenStatus === 'cancelled') throw refuse('pos: line cancelled', 'That line was cancelled.');
  const left = toServe(line);
  if (left <= 0) return { wrote: false };
  const qty = input.qty === undefined ? left : wholeNumber(input.qty, { what: 'The number served', min: 1, max: 999 });
  if (qty > left) throw refuse('pos: serve more than is left', `Only ${left} ${line.name} ${left === 1 ? 'is' : 'are'} left to serve.`);
  await writeServe(tx, actor, { storeId: input.storeId, pairingId, line, at, qty });
  return { wrote: true };
}

/**
 * T-524 R5 + T-671 S4: the ONE place a serve is written - the conditional update, the `pos.line_served` audit, the state bump. The kitchen's tap (`serveLine`) and the payment that
 * clears the table's leftover tickets (`serveLeftoverLines`) both go through here, so the two leave the same trail. `via` is the only difference in the audit body, and marks a serve the
 * kitchen did not make (`paid_cleared_qty`). T-800: `count_change` marks what still waited when the guests of a served package changed; its caller bumps the state once.
 */
async function writeServe(tx: Tx, actor: Actor, o: { storeId: string; pairingId: string | null; line: Awaited<ReturnType<typeof posV2Repo.getLine>> & object; at: Date; qty: number; via?: 'payment' | 'count_change'; by?: string }): Promise<boolean> {
  const { line, qty, at } = o;
  if (!(await posV2Repo.markLineServed(tx, actor.orgId, o.storeId, line.id, o.by ?? actor.personId, at, qty, { byPayment: o.via !== undefined }))) {
    // A payment never fails because the kitchen got there first: that line is already served, nothing is left to clear.
    if (o.via === 'payment') return false;
    // Another tap took the last of it between the read and the write.
    throw refuse('pos: serve more than is left', `${line.name} was just served. Refresh the ticket.`);
  }
  await audit(tx, actor, 'pos.line_served', {
    storeId: o.storeId, entityId: line.id, pairingId: o.pairingId, at,
    before: { status: line.kitchenStatus, servedQty: line.servedQty },
    after: { status: line.servedQty + qty + line.cancelledQty === line.qty ? 'served' : 'queued', name: line.name, qty, servedQty: line.servedQty + qty, ...(o.via ? { via: o.via } : {}) },
  });
  // A payment is ONE write to the polling counter (completeSale bumps it once), however many tickets it clears.
  if (!o.via) await posV2Repo.bumpStateVersion(tx, actor.orgId, o.storeId);
  return true;
}

/**
 * T-671 S4 (v1: paying a table clears its tickets): called by `completeSale` - online and when the inbox replays a sale - inside the sale's transaction, with the table's session
 * lock held. Every line of the table still on the board is marked served for what is left (a refill too), each with the same `pos.line_served` audit as a tap, `via: 'payment'`,
 * by the cashier who took the payment at the time of the sale. A line with nothing left, or already off the board, is not touched. Authorized by the sale itself.
 */
export async function serveLeftoverLines(tx: Tx, actor: Actor, o: { storeId: string; pairingId: string | null; sessionId: string; at: Date }): Promise<{ lineId: string; name: string; qty: number }[]> {
  const served: { lineId: string; name: string; qty: number }[] = [];
  // FOR UPDATE (session lock first, then the lines): a kitchen Serve tap that commits meanwhile is waited for, so the remainder is computed from what is true now.
  for (const line of await posV2Repo.listQueuedLinesOfSession(tx, actor.orgId, o.storeId, o.sessionId, { forUpdate: true })) {
    const qty = toServe(line);
    if (qty <= 0) continue;
    if (await writeServe(tx, actor, { storeId: o.storeId, pairingId: o.pairingId, line, at: o.at, qty, via: 'payment' })) served.push({ lineId: line.id, name: line.name, qty });
  }
  return served;
}

/**
 * T-787: what a table still waits for. Dine-in only (take-out is paid before it is cooked). `forUpdate` locks the queued lines, so a Serve in flight is waited for;
 * the caller holds the session lock first.
 */
export async function readPendingOrders(tx: Tx, orgId: string, storeId: string, session: { id: string; mode: string }, o: { forUpdate?: boolean; forVoid?: boolean } = {}): Promise<PendingOrders> {
  if (session.mode !== 'dine_in') return { lines: [], phoneOrders: 0 };
  const queued = await posV2Repo.listQueuedLinesOfSession(tx, orgId, storeId, session.id, o);
  const pending: PendingOrders = {
    lines: queued.filter((l) => toServe(l) > 0).map((l) => ({ id: l.id, name: l.name, ...(l.kind === 'package' ? { isPackage: true as const } : {}) })),
    phoneOrders: (await dinerOrdersRepo.listPending(tx, orgId, storeId, session.id)).length,
  };
  return o.forVoid ? pendingForVoid(pending) : pending;
}

export async function pendingOrdersOf(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string }): Promise<PendingOrders> {
  await requireStoreScope(tx, actor, input.storeId);
  const session = await posV2Repo.getTableSession(tx, actor.orgId, input.storeId, uuidInput(input.sessionId, 'The table id'));
  return session?.status === 'open' ? readPendingOrders(tx, actor.orgId, input.storeId, session) : { lines: [], phoneOrders: 0 };
}

/** T-671 S4: how far back the Recently served view reaches, (Ian's spec: "last 2 h"). The list is read-only: Ian, 3 Dec 2026, "Server cant undo that, cashier voids item if needed" - there is no recall. */
export const RECENTLY_SERVED_HOURS = 2;

/**
 * Cancel what is still to serve on a line. Shared by the till (`cancelLine`) and the kitchen (`cancelLineRemaining`); the caller has authorized. The part already
 * served stays on the bill ("Charge only what was served"); a line nothing was served on is cancelled whole, as it always was.
 */
async function cancelRemaining(tx: Tx, actor: Actor, o: { storeId: string; pairingId: string | null; lineId: string; reason: string; deps?: PosDeps; input: LineApprovalInput; kitchen: boolean }): Promise<{ wrote: boolean }> {
  const { reason } = assertFieldRules(POS_REASON_RULES, { reason: o.reason });
  const found = await posV2Repo.getLine(tx, actor.orgId, o.storeId, uuidInput(o.lineId, 'The line id'));
  if (!found) throw gone('pos: line not found', 'line');
  if (found.kitchenStatus === 'cancelled') return { wrote: false }; // Audit F6: a replay is answered before the table's state is judged
  await lockOpenSession(tx, actor.orgId, o.storeId, found.sessionId);
  // Lock the line and read it again: a serve racing this cancel has settled, so servedQty (the discount check, the audit quantity) is not stale.
  const line = (await posV2Repo.getLine(tx, actor.orgId, o.storeId, found.id, { forUpdate: true })) ?? found;
  if (line.kitchenStatus === 'cancelled') return { wrote: false };
  const left = toServe(line);
  if (left <= 0) throw refuse('pos: line served', 'That line was already served and cannot be cancelled.');
  // A package is never cancelled from the till or the kitchen: it and the guest count change by a server's request.
  if (line.kind === 'package') {
    if (o.kitchen && line.servedQty > 0) throw refuse('pos: package part served', 'Part of this package was already served. For the guests, a server taps Request change.');
    throw refuse('pos: package by request', PACKAGE_BY_REQUEST);
  }
  if (line.servedQty > 0) {
    // A part-served line keeps its served part on the bill.
    // A discount that covers more units than the served part would price a negative line: the till removes it first.
    const covered = (await posV2Repo.listLineDiscounts(tx, actor.orgId, o.storeId, [line.id])).filter((d) => d.status === 'active').reduce((a, d) => a + d.qty, 0);
    if (covered > line.servedQty) throw refuse('pos: discount covers more than served', `${line.name} has a discount on more than the ${line.servedQty} served. Remove the discount first.`);
  }
  // T-576: with the rule on, a manager's PIN (or approval) is needed; off, this returns {} and nothing below changes.
  const gate = await gateLineAction(tx, actor, { storeId: o.storeId, pairingId: o.pairingId, sessionId: line.sessionId, lineIds: [line.id], action: 'line.cancelled', targetId: line.id, deps: o.deps, input: o.input });
  await posV2Repo.markLinesCancelled(tx, actor.orgId, o.storeId, [line.id]);
  // T-729 ruling 5: a voucher line removed from an UNPAID bill gives the voucher back (the session is open here). A served line is refused above, so a served voucher stays used.
  if (line.voucherId) await freeVouchersForLines(tx, actor, { lineIds: [line.id], pairingId: o.pairingId, at: new Date() });
  await audit(tx, actor, 'pos.line_cancelled', {
    storeId: o.storeId, entityId: line.id, pairingId: o.pairingId, at: new Date(),
    before: { status: 'queued', name: line.name, qty: line.qty, servedQty: line.servedQty },
    after: { status: line.servedQty > 0 ? 'served' : 'cancelled', reason, qty: left, cancelledQty: line.cancelledQty + left, ...(gate.approvedBy ? { approvedBy: gate.approvedBy } : {}) },
  });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, o.storeId);
  return { wrote: true };
}

export async function cancelLine(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; lineId: string; reason: string } & LineApprovalInput, deps?: PosDeps): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, false);
  return cancelRemaining(tx, actor, { storeId: input.storeId, pairingId, lineId: input.lineId, reason: input.reason, deps, input, kitchen: false });
}

/**
 * T-668: the kitchen cancels what is still to serve on a line (Ian, 30 Nov 2026: "Kitchen staff, reason required"; "Charge only what was served"). Authorized by
 * `serve_pos_ticket` (kitchen staff) OR `record_sale`; a kitchen browser has no pairing, so `pairingId` may be null. The store's manager-PIN setting for line actions
 * applies exactly as at the till. A reason is required (the field rule's own sentence).
 */
export async function cancelLineRemaining(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; lineId: string; reason: string } & LineApprovalInput, deps?: PosDeps): Promise<{ wrote: boolean }> {
  // serve_pos_ticket OR record_sale: ask the first quietly, and let authorize() judge (and refuse with its own sentence) the one that applies.
  const capability = (await can(tx, actor, 'serve_pos_ticket', { storeId: input.storeId })) ? 'serve_pos_ticket' : 'record_sale';
  await authorize(tx, actor, capability, { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, true);
  return cancelRemaining(tx, actor, { storeId: input.storeId, pairingId, lineId: input.lineId, reason: input.reason, deps, input, kitchen: true });
}



// ---------------------------------------------------------------------------------------------------------------------
// T-681 S4 - the package of a table changes (the cashier approved a server's request). v1's bugs fixed (spec section 5): B1 the new package is priced at the moment of APPROVAL
// (through `writeLines`, the one pricing path: the daypart window of now, the bundle, the extra heads), not at the price captured when the request was made; B2 the old
// package line is CANCELLED, never deleted, and the table's senior/PWD (and other) discounts are re-applied to the new line, so no discount or void history vanishes.
// ---------------------------------------------------------------------------------------------------------------------
export const PACKAGE_SERVED_CHANGE = 'Part of this package was already served, so it cannot be swapped. Reject the request. For the guests, a server taps Request change.';
/** Audit H1: the sentence when a senior/PWD discount (the law, not the cashier's choice) cannot ride along to the new package. */
export const statutoryCannotCarry = (n: number): string => `The new package cannot keep the senior/PWD discount for ${n} ${n === 1 ? 'guest' : 'guests'} — change the package or the count first.`;
/** The words a cashier reads before confirming: what a dropped discount was. */
const DISCOUNT_WORD: Record<string, string> = { senior: 'senior discount', pwd: 'PWD discount', preset: 'preset discount', custom: 'custom discount' };
export const droppedLine = (d: { kind: string; qty: number }): string => `The ${DISCOUNT_WORD[d.kind] ?? `${d.kind} discount`} on ${d.qty} ${d.qty === 1 ? 'guest' : 'guests'} will be dropped: the new package cannot take it.`;
export const removedLine = (d: { kind: string; qty: number }): string => `The ${DISCOUNT_WORD[d.kind] ?? `${d.kind} discount`} for ${d.qty} ${d.qty === 1 ? 'guest' : 'guests'} will be removed: the package line is made again. Add it again after.`;
/** Audit L9: the first required choice group (min selections above 0) of the new package that the table's old package line did not make, or null. */
export function missingRequiredChoice(variant: { optionGroups: readonly { name: string; minSelections: number; values: readonly { id: string }[] }[] }, chosen: readonly string[]): string | null {
  const have = new Set(chosen);
  for (const g of variant.optionGroups) if (g.minSelections > g.values.filter((v) => have.has(v.id)).length) return g.name;
  return null;
}
export interface SwapPackageResult {
  cancelledLineIds: string[];
  newLineIds: string[];
  fromName: string;
  toName: string;
  heads: number;
  carried: { kind: string; qty: number }[];
  dropped: { kind: string; qty: number; reason: string }[];
}

export async function swapPackage(tx: Tx, actor: Actor, ctx: { storeId: string; pairingId: string | null }, session: SessionRow, variantId: string, at: Date): Promise<SwapPackageResult> {
  await authorize(tx, actor, 'record_sale', { storeId: ctx.storeId }); // the cashier's right, asked again here: this is the one place a package line is swapped
  const live = await loadLiveLines(tx, actor.orgId, ctx.storeId, session.id);
  const old = live.filter((l) => l.kind === 'package');
  if (old.length === 0) throw refuse('pos: no package to change', 'This table has no package to change.');
  if (old.some((l) => l.kitchenStatus === 'served' || l.servedQty > 0)) throw refuse('pos: package served, cannot swap', PACKAGE_SERVED_CHANGE);
  const variants = new Set(old.map((l) => l.menuItemVariantId));
  if (variants.size === 1 && variants.has(variantId)) throw refuse('pos: same package', 'This table is already on that package.');
  const asOf = await loadStoreMenuWithVersions(tx, actor.orgId, ctx.storeId, at);
  const item = asOf.menu.menu.items.find((i) => i.itemType === 'package' && i.variants.some((v) => v.id === variantId));
  if (!item) throw refuse('pos: package not on sale', 'That package is not on sale at this store right now. Reject the request or ask for another package.');
  const variant = item.variants.find((v) => v.id === variantId)!;
  const heads = billedHeads(session.headsCashier, session.headsServer);
  // The seating flavours the table chose stay when the new package offers the same value; a choice it does not offer is dropped (the cashier re-picks nothing: refills show every flavour).
  const offered = new Set(variant.optionGroups.flatMap((g) => g.values.map((v) => v.id)));
  const keep = [...new Set(old.flatMap((l) => l.optionValueIds ?? []))].filter((id) => offered.has(id));
  const oldDiscounts = old.flatMap((l) => l.discounts);
  const oldName = old.find((l) => l.bundleHeads !== null)?.name ?? old[0]!.name;
  // Audit M4 (as followHeads): the cancelled line's discounts come off it, so a discount report never counts the same guest on the old line and the new one. The rows stay as history (status removed).
  await posV2Repo.removeLineDiscounts(tx, actor.orgId, ctx.storeId, oldDiscounts.map((d) => d.id), actor.personId, at);
  await posV2Repo.markLinesCancelled(tx, actor.orgId, ctx.storeId, old.map((l) => l.id));
  const { written } = await writeLines(tx, actor, ctx, session, [{ lineId: randomUUID(), menuItemId: item.id, variantId, qty: heads, addedAtDevice: at, ...(keep.length > 0 ? { optionValueIds: keep } : {}) }]);
  // B2: the discounts follow the guests. Statutory (senior/PWD) first, each into the new line(s) with room (a discount never covers more units than the line has; a fixed amount above the new unit price is not carried).
  const slots = written.map((l) => ({ line: l, room: capacityOf(l.qty, l.bundleHeads) }));
  const carried: SwapPackageResult['carried'] = [];
  const dropped: SwapPackageResult['dropped'] = [];
  const rows: posV2Repo.NewLineDiscount[] = [];
  const statutoryFirst = [...oldDiscounts].sort((a, b) => Number(b.kind === 'senior' || b.kind === 'pwd') - Number(a.kind === 'senior' || a.kind === 'pwd'));
  for (const d of statutoryFirst) {
    let left = d.qty;
    for (const s of slots) {
      if (left <= 0) break;
      if (d.valueType === 'fixed' && compare(money(d.value), s.line.unitPrice) > 0) continue;
      if (compare(s.line.unitPrice, ZERO) <= 0) continue; // a free line takes no discount (addLineDiscount's rule)
      const take = Math.min(left, s.room);
      if (take <= 0) continue;
      rows.push({ id: randomUUID(), orgId: actor.orgId, storeId: ctx.storeId, sessionLineId: s.line.id, kind: d.kind, presetId: d.presetId, valueType: d.valueType, value: money(d.value), qty: take, dinerNo: d.dinerNo, appliedBy: d.appliedBy, appliedAtDevice: d.appliedAtDevice });
      s.room -= take;
      left -= take;
      carried.push({ kind: d.kind, qty: take });
    }
    if (left > 0) dropped.push({ kind: d.kind, qty: left, reason: 'no room or price too low on the new package' });
  }
  // Audit H1: senior/PWD is the law, so it is never silently dropped: the approval is refused (the whole transaction rolls back) and the cashier changes the package or the count first.
  const lostStatutory = dropped.filter((d) => d.kind === 'senior' || d.kind === 'pwd').reduce((a, d) => a + d.qty, 0);
  if (lostStatutory > 0) throw refuse('pos: package cannot keep statutory discount', statutoryCannotCarry(lostStatutory));
  await posV2Repo.insertLineDiscounts(tx, rows);
  return { cancelledLineIds: old.map((l) => l.id), newLineIds: written.map((l) => l.id), fromName: oldName, toName: written[0]!.name, heads, carried, dropped };
}

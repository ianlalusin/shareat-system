/**
 * T-726 R1a / T-777 WO-30 - the `remittance` replay kind (label "Handovers"). docs/tasks/777-wo-30-replay-handovers-and-transfers.md.
 *
 * v1 has no remittance document: the figures sit ON the sales day (`actualRemittanceCash`, `actualRemittanceOnline`, `remittedAt`) and the money, with where it went, sits on that day's
 * transfers. Each v1 day becomes ONE v2 remittance, one line per handover, through the function the Remittance screen uses (`createRemittance`), so every v2 rule applies.
 *
 *  - It runs AFTER the sales_day kind: the day must already be landed. Days are listed oldest first, and a day settles only itself.
 *  - The cash and online handovers must add up to v1's two figures.
 *  - The replay never declares an overage. v2 derives the difference; it must equal v1's `remittanceDiscrepancyCash`, or the day is refused and rolled back with both figures.
 *  - The handover is dated the day its last transfer was made; one made after the run's last day waits.
 *  - A non-voided v1 shortage charge charges the difference to the mapped person (`resolveRemittanceVariance`); otherwise it stays open.
 *  - The replay does not verify days: until a day is verified the domain's own sentence is the refusal.
 *  - A wipe reverses the remittance (`reverseRemittance`), only if the replay actor made it.
 */
import { auditLogRepo, masterLinksRepo, remittanceRepo, salesDaysRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import type { Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { add, compare, fromCentavos, money, moneyFromLegacyFloat, negate, subtract, toCentavos, ZERO, type Money } from '@shareat/core/money';
import { RefusalError } from '../shared/refusal';
import { createRemittance, resolveRemittanceVariance, reverseRemittance } from '../remittance';
import { isEmptyValue, pesoText } from '../../../etl/src/replay/v1-sales-day-fields';
import { classifyTransfer, type TransferVerdict } from '../../../etl/src/replay/v1-transfer-fields';
import { NO_MONEY_IN_V1, WAIT_HANDOVER } from './constants';
import { isFromCashier, isHandover, listTransfers, mayBeHandover, storeAccountResolver, unlinkedAccount, type HeldAccount } from './handover';
import { salesDayKind } from './sales-day';
import type { Landed, Refused, ReplayContext, ReplayKind, ReplayStore, V1Doc, V1Lister } from './types';

/** The day's fields the handover reads. The document handed to `land` carries only these and the day's transfers, so a changed transfer changes its hash. */
const DAY_FIELDS: readonly string[] = [
  'status', 'actualRemittanceCash', 'actualRemittanceOnline', 'remittedAt', 'remittedByUid', 'remittanceDiscrepancyCash', 'remittanceRefNo',
  'shortageCharges', 'shortageChargeStatus', 'shortageChargedToStaffId', 'shortageChargedToStaffName', 'shortageChargeAmount', 'shortageChargeVoidedAt',
];

function dateOf(doc: V1Doc): string {
  return doc.path.slice(doc.path.lastIndexOf('/') + 1);
}

/** A v1 figure in pesos: 0.00 when absent or not a number above zero. */
function figureOf(data: Readonly<Record<string, unknown>>, field: string): Money {
  const v = data[field];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? moneyFromLegacyFloat(v).value : ZERO;
}

const handedIn = (data: Readonly<Record<string, unknown>>): Money => add(figureOf(data, 'actualRemittanceCash'), figureOf(data, 'actualRemittanceOnline'));

const transfersOf = (data: Readonly<Record<string, unknown>>): Record<string, unknown>[] => (Array.isArray(data['transfers']) ? (data['transfers'] as Record<string, unknown>[]) : []);

/** True when v1 says the day was remitted. A voided v1 day is not (the sales_day kind refuses it). */
export function hasRemittance(data: Readonly<Record<string, unknown>>): boolean {
  if (data['status'] === 'voided') return false;
  return compare(handedIn(data), ZERO) > 0 || !isEmptyValue(data['remittedAt']);
}

/** The v1 staff id a non-voided shortage charge names, or null when v1 holds no live charge. Reads the charges array first, then the single legacy charge fields. */
export function liveShortageCharge(data: Readonly<Record<string, unknown>>): { staffId: string; staffName: string } | null {
  const charges = data['shortageCharges'];
  if (Array.isArray(charges)) {
    for (const c of charges) {
      if (!c || typeof c !== 'object') continue;
      const row = c as Record<string, unknown>;
      const voided = row['voided'] === true || row['status'] === 'voided' || !isEmptyValue(row['voidedAt']);
      const staff = row['staffId'] ?? row['chargedToStaffId'] ?? row['personId'];
      if (!voided && typeof staff === 'string' && staff.trim() !== '') return { staffId: staff, staffName: typeof row['staffName'] === 'string' ? row['staffName'] : '' };
    }
  }
  const staff = data['shortageChargedToStaffId'];
  const voided = !isEmptyValue(data['shortageChargeVoidedAt']) || data['shortageChargeStatus'] === 'voided';
  if (!voided && typeof staff === 'string' && staff.trim() !== '' && data['shortageChargeStatus'] === 'charged') {
    return { staffId: staff, staffName: typeof data['shortageChargedToStaffName'] === 'string' ? data['shortageChargedToStaffName'] : '' };
  }
  return null;
}

interface Handover {
  readonly v: TransferVerdict;
  readonly path: string | undefined;
  readonly from: HeldAccount;
  readonly to: HeldAccount;
}

const pesosOf = (ms: readonly Handover[]): Money => fromCentavos(ms.reduce((sum, h) => sum + toCentavos(moneyFromLegacyFloat(h.v.amount).value), 0n));

export const remittanceKind: ReplayKind = {
  kind: 'remittance',
  label: 'Handovers',
  order: 65,

  async listV1(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<V1Doc[]> {
    const days = (await salesDayKind.listV1(lister, store, from, to)).filter((d) => d.data['status'] !== 'voided');
    const transfers = (await listTransfers(lister, store, from, to)).sort((a, b) => a.path.localeCompare(b.path));
    const out: V1Doc[] = [];
    for (const day of days) {
      const ownDocs = transfers.filter((t) => t.data['businessDate'] === dateOf(day));
      const own = ownDocs.map((t) => t.data);
      if (!hasRemittance(day.data) && !own.some((t) => mayBeHandover(classifyTransfer(t)))) continue;
      out.push({ path: day.path, data: { ...Object.fromEntries(DAY_FIELDS.filter((f) => day.data[f] !== undefined).map((f) => [f, day.data[f]])), transfers: own }, transferPaths: ownDocs.map((t) => t.path) });
    }
    return out.sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  },

  v1Amount(doc) {
    const amount = handedIn(doc.data);
    return compare(amount, ZERO) > 0 ? amount : null;
  },

  v1BusinessDate: dateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, ctx: ReplayContext): Promise<Landed | Refused> {
    const data = doc.data;
    const date = dateOf(doc);
    const verdicts = transfersOf(data).map(classifyTransfer);
    const unknown = [...new Set(verdicts.flatMap((v) => v.unknown))];
    if (unknown.length > 0) return { refused: `v1 holds a field this replay does not know: ${unknown.join(', ')}` };
    const broken = verdicts.find((v) => !v.voided && v.problem !== null);
    if (broken) return { refused: broken.problem! };

    const v1Cash = figureOf(data, 'actualRemittanceCash');
    const v1Online = figureOf(data, 'actualRemittanceOnline');
    const candidates = verdicts.filter(mayBeHandover);
    if (candidates.length === 0 && compare(add(v1Cash, v1Online), ZERO) === 0) return { refused: NO_MONEY_IN_V1 };

    const resolve = await storeAccountResolver(tx, actor.orgId, store);
    const cash: Handover[] = [];
    const online: Handover[] = [];
    for (const v of candidates) {
      const from = resolve(v.sourceId);
      if (!from) return { refused: unlinkedAccount(v.sourceId) };
      if (!isFromCashier(v, resolve)) continue;
      const to = resolve(v.targetId);
      if (!to) return { refused: unlinkedAccount(v.targetId) };
      if (isHandover(v, resolve, true)) (from.instrument === 'cash' ? cash : online).push({ v, from, to, path: doc.transferPaths?.[verdicts.indexOf(v)] });
    }
    const tracks: [string, Money, Handover[]][] = [['cash', v1Cash, cash], ['online', v1Online, online]];
    for (const [what, figure, list] of tracks) {
      const sum = pesosOf(list);
      if (compare(sum, figure) !== 0) return { refused: `v1 says ₱${figure} ${what} was handed over, but its ${what} transfers of the day add up to ₱${sum}` };
    }
    const moves = [...cash, ...online];
    if (moves.length === 0) return { refused: NO_MONEY_IN_V1 };
    const feed = moves.find((h) => h.v.fee > 0);
    if (feed) {
      return { refused: `a handover of this day has a transfer fee of ₱${moneyFromLegacyFloat(feed.v.fee).value}, which a v2 handover cannot carry: record this day by hand in v2` };
    }

    const dayLink = await v1ReplayRepo.getLink(tx, actor.orgId, 'sales_day', doc.path);
    const day = dayLink?.state === 'landed' && dayLink.v2Id ? await salesDaysRepo.getById(tx, actor.orgId, dayLink.v2Id) : undefined;
    if (!day || day.status === 'voided') return { refused: 'sales day not replayed yet' };
    for (const h of moves) {
      const plain = h.path ? await v1ReplayRepo.getLink(tx, actor.orgId, 'cash_transfer', h.path) : undefined;
      if (plain?.state === 'landed') return { refused: 'a handover of this day was already copied as a plain transfer: wipe Transfers for the day, then run Handovers again' };
    }

    const remittedOn = toBusinessDate(new Date(Math.max(...moves.map((h) => h.v.createdAtMs))));
    if (ctx.runTo && remittedOn.localeCompare(ctx.runTo) > 0) return { refused: `${WAIT_HANDOVER} (on ${remittedOn}): run a later last day to copy it, or record it in v2 if it was made after the store left v1` };

    const handed = add(v1Cash, v1Online);
    const v1Variance = pesoText(data['remittanceDiscrepancyCash']) ?? '0.00';
    if (day.status === 'verified') {
      const reports = await remittanceRepo.endDayReports(tx, actor.orgId, { storeId: store.storeId, upTo: remittedOn });
      const older = reports.find((r) => r.remittable && r.businessDate.localeCompare(date) < 0 && compare(money(r.owed), ZERO) > 0);
      if (older) return { refused: `${older.businessDate} still owes money in v2 and the oldest day is handed over first: replay it before ${date}` };
      const owed = money(reports.find((r) => r.businessDate === date)?.owed ?? '0');
      const short = compare(handed, owed) < 0;
      if (compare(handed, owed) > 0 || (short && compare(money(v1Variance), negate(subtract(owed, handed))) !== 0)) {
        return {
          refused: `v1 handed over ₱${handed} but v2 says this day owes ₱${owed}. Run the other kinds first (an expense or payment of the day may not be copied yet). If it stays, record this day by hand in v2`,
        };
      }
    }

    const reference = typeof data['remittanceRefNo'] === 'string' && data['remittanceRefNo'].trim() !== '' ? data['remittanceRefNo'].trim() : null;
    let made;
    try {
      made = await createRemittance(tx, actor, {
        storeId: store.storeId,
        remittedOn,
        settleThrough: date,
        lines: moves.map((h) => ({ fromMoneyAccountId: h.from.id, toMoneyAccountId: h.to.id, amount: String(moneyFromLegacyFloat(h.v.amount).value) })),
        reference,
        notes: `Replayed from v1 (${doc.path})`,
      });
    } catch (e) {
      // The remittance domain still throws plain sentences for its day and cap rules; they are its refusals, so they become this record's refusal (rolled back, nothing written).
      if (!(e instanceof RefusalError) && e instanceof Error && e.message.startsWith('createRemittance: ')) return { refused: e.message.slice('createRemittance: '.length) };
      throw e;
    }

    // createRemittance allocates FIFO over every owed verified day up to this one; the replay may only settle the day it is replaying (the refusal rolls the record back).
    if (made.settled.length !== 1 || made.settled[0]!.businessDate !== date) {
      const days = made.settled.map((s) => s.businessDate).join(', ') || 'no day';
      return { refused: `v2 would settle ${days} with this handover, not only ${date}, so the replay refuses it rather than settle the wrong days` };
    }

    const v2Variance = made.variance === null ? '0.00' : pesoText(Number(made.variance)) ?? '0.00';
    if (compare(money(v2Variance), money(v1Variance)) !== 0) {
      return { refused: `v2 works out a variance of ₱${v2Variance} for this handover but v1 recorded ₱${v1Variance}` };
    }

    let charged: string | null = null;
    const charge = liveShortageCharge(data);
    if (charge && made.varianceId && compare(money(v1Variance), money('0')) < 0) {
      const person = (await masterLinksRepo.linksFor(tx, actor.orgId, 'person')).find((l) => l.v1Id === charge.staffId);
      if (!person) return { refused: `v1 charged the shortage to staff ${charge.staffName || charge.staffId}, who is not linked to a v2 person` };
      await resolveRemittanceVariance(tx, actor, { varianceId: made.varianceId, action: 'charge', personId: person.v2Id, reason: 'Charged in v1 (replayed)', on: remittedOn });
      charged = person.v2Id;
    }

    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'replay.remittance_landed',
      storeId: store.storeId,
      entityId: made.id,
      before: null,
      after: {
        v1Path: doc.path,
        businessDate: date,
        remittedOn,
        remittedByV1Uid: typeof data['remittedByUid'] === 'string' ? data['remittedByUid'] : null,
        v1Cash: String(v1Cash),
        v1Online: String(v1Online),
        v1Variance,
        v2Variance,
        chargedToPersonId: charged,
      },
      source: 'manual',
    });
    return { v2Table: 'remittances', v2Id: made.id };
  },

  v2Totals(tx, orgId, input) {
    return v1ReplayRepo.remittanceTotalsOfLinks(tx, orgId, input);
  },

  async wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string) {
    if (link.v2Table !== 'remittances' || !link.v2Id) return { blocked: 'the link does not name a remittance' };
    const r = await remittanceRepo.getById(tx, actor.orgId, link.v2Id);
    if (!r || r.status !== 'posted') return 'wiped'; // nothing left to take back
    if (r.createdBy !== actor.personId) return { blocked: 'that remittance was not created by the replay, so it is left alone' };
    try {
      await reverseRemittance(tx, actor, { remittanceId: r.id, reason: `Withdrawn by the v1 replay wipe (run ${runId})` });
    } catch (e) {
      if (e instanceof RefusalError) return { blocked: e.userMessage };
      throw e;
    }
    return 'wiped';
  },
};

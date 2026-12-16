/**
 * T-726 R1a - the `remittance` replay kind. docs/tasks/726-replay-r1a-sales-day-complete.md ("The remittance kind").
 *
 * v1 has no separate remittance document for a normal day: the remittance facts live ON the sales day (`actualRemittanceCash`, `remittedAt`, `remittanceRefNo`, the cash destination,
 * `remittanceDiscrepancyCash`, `shortageCharges`). This kind reads the SAME `salesDays` documents as the sales_day kind and, for each day that carries a remittance, lands ONE v2 remittance
 * through the function the Remittance screen uses (`createRemittance`), as the replay actor, so every v2 rule applies (verified days only, the handover cap, the float rule, FIFO
 * allocation, the money transfer through the one transfer path, the audit row).
 *
 *  - It runs AFTER the sales_day kind (order 20): the day must already be landed ("sales day not replayed yet" otherwise).
 *  - v2 derives the variance itself (what the verified days owe against what was handed over). v1's `remittanceDiscrepancyCash` must equal it: a day where v2 cannot reproduce v1's
 *    variance is REFUSED and rolled back, naming both figures. When v1 was over, the overage is declared on the line so the domain's cap lets it through.
 *  - A non-voided v1 shortage charge charges the variance to the mapped person (`resolveRemittanceVariance`); otherwise it stays open.
 *  - Only a VERIFIED v2 day is remittable and the replay does not verify days (that posts revenue and needs a second person): until the day is verified the domain's own sentence is the refusal.
 *  - A wipe reverses the remittance (`reverseRemittance`), only if the replay actor made it.
 */
import { auditLogRepo, masterLinksRepo, moneyAccountsRepo, remittanceRepo, salesDaysRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import type { Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { compare, money, moneyFromLegacyFloat, type Money } from '@shareat/core/money';
import { RefusalError } from '../shared/refusal';
import { createRemittance, resolveRemittanceVariance, reverseRemittance } from '../remittance';
import { isEmptyValue, pesoText } from '../../../etl/src/replay/v1-sales-day-fields';
import { accountLinkFor, salesDayKind } from './sales-day';
import type { Landed, Refused, ReplayContext, ReplayKind, ReplayStore, V1Doc, V1Lister } from './types';

function dateOf(doc: V1Doc): string {
  return doc.path.slice(doc.path.lastIndexOf('/') + 1);
}

function cashOf(data: Readonly<Record<string, unknown>>): Money | null {
  const v = data['actualRemittanceCash'];
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  return moneyFromLegacyFloat(v).value;
}

/** A day carries a remittance when v1 recorded cash handed over or a remitted time. A voided v1 day carries none (it is refused by the sales_day kind). */
export function hasRemittance(data: Readonly<Record<string, unknown>>): boolean {
  if (data['status'] === 'voided') return false;
  return cashOf(data) !== null || !isEmptyValue(data['remittedAt']);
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

export const remittanceKind: ReplayKind = {
  kind: 'remittance',
  label: 'Remittances',
  order: 20,

  async listV1(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<V1Doc[]> {
    return (await salesDayKind.listV1(lister, store, from, to)).filter((d) => hasRemittance(d.data));
  },

  v1Amount(doc) {
    return cashOf(doc.data);
  },

  v1BusinessDate: dateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, _ctx: ReplayContext): Promise<Landed | Refused> {
    void _ctx;
    const data = doc.data;
    const date = dateOf(doc);
    const cash = cashOf(data);
    if (!cash) return { refused: 'v1 records a remittance time but no cash amount, so there is nothing to hand over' };

    const dayLink = await v1ReplayRepo.getLink(tx, actor.orgId, 'sales_day', doc.path);
    const day = dayLink?.state === 'landed' && dayLink.v2Id ? await salesDaysRepo.getById(tx, actor.orgId, dayLink.v2Id) : undefined;
    if (!day || day.status === 'voided') return { refused: 'sales day not replayed yet' };

    const destId = typeof data['cashDestAccountId'] === 'string' ? (data['cashDestAccountId'] as string).trim() : '';
    if (!destId) return { refused: 'v1 names no destination account for the cash, so there is no v2 account to hand it to' };
    const accountLinks = await masterLinksRepo.linksFor(tx, actor.orgId, 'money_account');
    const dest = accountLinkFor(accountLinks, destId, store.v1StoreId);
    if (!dest) return { refused: `v1 account ${destId} is not linked to a v2 money account, so the remittance has nowhere to go` };

    const accounts = await moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId, { storeId: store.storeId });
    const tills = accounts.filter((a) => a.instrument === 'cash' && a.custodian === 'cashier');
    if (tills.length === 0) return { refused: `${store.name} has no cashier cash account in v2 to hand the cash over from` };
    if (tills.length > 1) return { refused: `${store.name} has ${tills.length} cashier cash accounts in v2, so the replay cannot tell which one the cash left from` };
    const till = tills[0]!;

    const remittedAt = data['remittedAt'];
    const remittedOn = typeof remittedAt === 'number' && Number.isFinite(remittedAt) ? toBusinessDate(new Date(remittedAt)) : date;
    const v1Variance = pesoText(data['remittanceDiscrepancyCash']) ?? '0.00';
    const reference = typeof data['remittanceRefNo'] === 'string' && data['remittanceRefNo'].trim() !== '' ? data['remittanceRefNo'].trim() : null;

    let made;
    try {
      made = await createRemittance(tx, actor, {
        storeId: store.storeId,
        remittedOn,
        lines: [{ fromMoneyAccountId: till.id, toMoneyAccountId: dest.v2Id, amount: String(cash), declaredOverage: compare(money(v1Variance), money('0')) > 0 ? v1Variance : null }],
        reference,
        notes: `Replayed from v1 (${doc.path})`,
      });
    } catch (e) {
      // The remittance domain still throws plain sentences for its day and cap rules; they are its refusals, so they become this record's refusal (rolled back, nothing written).
      if (!(e instanceof RefusalError) && e instanceof Error && e.message.startsWith('createRemittance: ')) return { refused: e.message.slice('createRemittance: '.length) };
      throw e;
    }

    // createRemittance allocates FIFO over EVERY owed verified day up to the remitted date; the replay may only settle the day it is replaying (the refusal rolls the record back).
    if (made.settled.length !== 1 || made.settled[0]!.businessDate !== date) {
      const days = made.settled.map((s) => s.businessDate).join(', ') || 'no day';
      return { refused: `v2 would settle ${days} with this handover, not only ${date}: an older day still owes cash, so the replay refuses it rather than settle the wrong days` };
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
      await resolveRemittanceVariance(tx, actor, { varianceId: made.varianceId, action: 'charge', personId: person.v2Id, reason: 'Charged in v1 (replayed)' });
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
        v1Cash: String(cash),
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

/**
 * T-777 WO-30 - the `cash_transfer` replay kind: every v1 transfer that is not a handover becomes a v2 money transfer. docs/tasks/777-wo-30-replay-handovers-and-transfers.md rulings 7, 8 and 14.
 *
 * A handover belongs to the `remittance` kind of its day (skipped grey). The opening count of the books' first day holds the money as it stood the night before, so a transfer
 * dated before the opening entry but made on or after it lands on the day it was MADE; one made before it is already inside the count.
 * It lands through `createMoneyTransfer`; a wipe takes it back with `voidMoneyTransfer`, only when the replay made it.
 */
import { auditLogRepo, moneyTransfersRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import type { Actor } from '@shareat/auth';
import { addDays, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { add, moneyFromLegacyFloat } from '@shareat/core/money';
import { RefusalError } from '../shared/refusal';
import { createMoneyTransfer, voidMoneyTransfer } from '../money-transfers';
import { classifyTransfer } from '../../../etl/src/replay/v1-transfer-fields';
import { BELONGS_TO_HANDOVER, HELD_IN_OPENING, VOIDED_IN_V1 } from './constants';
import { isHandover, listTransfers, storeAccountResolver, unlinkedAccount } from './handover';
import { unspentReplayId } from './ids';
import type { Landed, Refused, ReplayContext, ReplayKind, ReplayStore, V1Doc, V1ListFacts, V1Lister } from './types';

// shortcut: a December transfer made more than 31 days after its date is not found; record it in v2 by hand.
export const LOOK_BACK_DAYS = 31;

const madeOn = (ms: unknown): string | null => (typeof ms === 'number' && Number.isFinite(ms) ? toBusinessDate(new Date(ms)) : null);

function landDateOf(doc: V1Doc): string {
  return doc.transfer?.landDate ?? (typeof doc.data['businessDate'] === 'string' ? doc.data['businessDate'] : '');
}

export const cashTransferKind: ReplayKind = {
  kind: 'cash_transfer',
  label: 'Transfers',
  order: 70,

  async listV1(lister: V1Lister, store: ReplayStore, from: string, to: string, facts?: V1ListFacts): Promise<V1Doc[]> {
    const back = addDays(parseBusinessDate(from), -LOOK_BACK_DAYS);
    const docs = await listTransfers(lister, store, back, to);
    const reports = new Set(
      (await lister.list(`stores/${store.v1StoreId}/salesDays`, back, to)).filter((d) => d.data['status'] !== 'voided').map((d) => d.path.slice(d.path.lastIndexOf('/') + 1)),
    );
    const openingDate = facts?.openingDate ?? null;
    const out: V1Doc[] = [];
    for (const d of docs) {
      const date = typeof d.data['businessDate'] === 'string' ? d.data['businessDate'] : '';
      const made = madeOn(d.data['createdAtMs']);
      const carried = openingDate !== null && made !== null && date.localeCompare(openingDate) < 0 && made.localeCompare(openingDate) >= 0;
      const lookedBack = date.localeCompare(from) < 0;
      if (lookedBack && !(made !== null && made.localeCompare(from) >= 0 && (carried || openingDate === null))) continue;
      out.push({ ...d, transfer: { landDate: made !== null && (carried || lookedBack) ? made : date, hasReport: reports.has(date), openingDate, lookedBack } });
    }
    const at = (d: V1Doc) => `${landDateOf(d)}|${String(d.data['createdAtMs']).padStart(15, '0')}|${d.path}`;
    return out.sort((a, b) => at(a).localeCompare(at(b)));
  },

  v1Amount(doc) {
    const v = classifyTransfer(doc.data);
    return v.voided || v.amount <= 0 ? null : moneyFromLegacyFloat(v.amount).value;
  },

  v1BusinessDate: landDateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, _ctx: ReplayContext): Promise<Landed | Refused> {
    void _ctx;
    const v = classifyTransfer(doc.data);
    if (v.unknown.length > 0) return { refused: `v1 holds a field this replay does not know: ${v.unknown.join(', ')}` };
    if (v.voided) return { refused: `${VOIDED_IN_V1}: v2 keeps no transfer for it` };
    if (v.problem) return { refused: v.problem };

    const facts = doc.transfer;
    const made = toBusinessDate(new Date(v.createdAtMs));
    const openingDate = facts?.openingDate ?? null;
    const beforeBooks = openingDate !== null && v.businessDate.localeCompare(openingDate) < 0;
    if (beforeBooks && made.localeCompare(openingDate) < 0) return { refused: HELD_IN_OPENING };
    if (openingDate === null && facts?.lookedBack) {
      return { refused: `${store.name} has no posted opening balance, so the replay cannot tell whether the opening count already holds this transfer of ${v.businessDate}` };
    }
    const date = beforeBooks ? made : v.businessDate;

    const resolve = await storeAccountResolver(tx, actor.orgId, store);
    if (!beforeBooks && isHandover(v, resolve, facts?.hasReport === true)) return { refused: BELONGS_TO_HANDOVER };
    const source = resolve(v.sourceId);
    if (!source) return { refused: unlinkedAccount(v.sourceId) };
    const target = resolve(v.targetId);
    if (!target) return { refused: unlinkedAccount(v.targetId) };

    const amountIn = moneyFromLegacyFloat(v.amount).value;
    const amountOut = add(amountIn, moneyFromLegacyFloat(v.fee).value);
    const requestId = await unspentReplayId(`${actor.orgId}|cash_transfer|${doc.path}`, async (id) => (await moneyTransfersRepo.getById(tx, actor.orgId, id))?.status === 'voided');
    if (!requestId) return { refused: 'this transfer has been wiped too many times to be replayed again' };

    let created;
    try {
      created = await createMoneyTransfer(tx, actor, {
        requestId,
        fromMoneyAccountId: source.id,
        toMoneyAccountId: target.id,
        amountOut: String(amountOut),
        amountIn: String(amountIn),
        transferDate: date,
        notes: v.reason,
      });
    } catch (e) {
      if (!(e instanceof RefusalError) && e instanceof Error && e.message.startsWith('createMoneyTransfer: ')) return { refused: e.message.slice('createMoneyTransfer: '.length) };
      throw e;
    }

    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'replay.cash_transfer_landed',
      storeId: store.storeId,
      entityId: created.id,
      before: null,
      after: { v1Path: doc.path, businessDate: v.businessDate, landedOn: date, amount: String(amountIn), fee: created.fee },
      source: 'manual',
    });
    return { v2Table: 'money_transfers', v2Id: created.id };
  },

  v2Totals(tx, orgId, input) {
    return v1ReplayRepo.cashTransferTotalsOfLinks(tx, orgId, input);
  },

  async wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string) {
    if (link.v2Table !== 'money_transfers' || !link.v2Id) return { blocked: 'the link does not name a money transfer' };
    const t = await moneyTransfersRepo.getById(tx, actor.orgId, link.v2Id);
    if (!t || t.status !== 'posted') return 'wiped';
    if (t.createdBy !== actor.personId) return { blocked: 'that transfer was not created by the replay, so it is left alone' };
    try {
      await voidMoneyTransfer(tx, actor, { moneyTransferId: t.id, reason: `Withdrawn by the v1 replay wipe (run ${runId})` });
    } catch (e) {
      if (e instanceof RefusalError) return { blocked: e.userMessage };
      if (e instanceof Error && e.message.startsWith('voidMoneyTransfer: ')) return { blocked: e.message.slice('voidMoneyTransfer: '.length) };
      throw e;
    }
    return 'wiped';
  },
};

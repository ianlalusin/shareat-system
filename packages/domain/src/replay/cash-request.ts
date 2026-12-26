/**
 * T-777 S6 - the `cash_request` replay kind: v1 `stores/{s}/cashRequests/{id}`. docs/tasks/777-wo-27-replay-cash-requests.md.
 *
 * A float lands as the screen would have made it (ask, approve, release, all on `dayKey`; the return on the day the cash was there again), in one transaction with the
 * link. What the request still holds afterwards is for the match to say; the replay charges nobody and closes nothing. A wipe reverses the return, then the release,
 * and withdraws the request, only while nothing is spent from it and no person has touched it.
 */
import { auditLogRepo, cashRequestsRepo, masterLinksRepo, moneyAccountsRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { authorize, type Actor } from '@shareat/auth';
import { compare, money, moneyFromLegacyFloat, ZERO, type Money } from '@shareat/core/money';
import { toBusinessDate } from '@shareat/core/datetime';
import { createCashRequest, decideCashRequest, releaseCashRequest, settleCashRequest } from '../cash-requests';
import { reverseEntry } from '../ledger/reverse-entry';
import { normaliseBusinessDate } from '../../../etl/src/dual-run/week';
import { classifyCashRequest, type CashSource } from '../../../etl/src/replay/v1-cash-request-fields';
import { NO_MONEY_IN_V1, RETURN_AFTER_RUN_FLAG, SUB_CENTAVO_FLAG, VOIDED_IN_V1 } from './constants';
import { v1FundingAccount } from './funding-account';
import { replayUuid } from './ids';
import { CASH_REQUEST_DATE_FIELD, listCashRequestDocs } from './requesters';
import { accountLinkFor } from './sales-day';
import type { Landed, Refused, ReplayContext, ReplayKind, ReplayStore, V1Doc, V1Lister, WipeBlocked } from './types';

const DEFAULT_PURPOSE = 'Cash request (old system)';

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function moneyOf(v: unknown): Money | null {
  return typeof v === 'number' && Number.isFinite(v) ? moneyFromLegacyFloat(v).value : null;
}

function dateOf(doc: V1Doc): string {
  const raw = doc.data[CASH_REQUEST_DATE_FIELD];
  return normaliseBusinessDate(raw) ?? (typeof raw === 'string' ? raw.trim() : '');
}

/** The v2 account v1's cashier / office / online means, at this store. */
async function accountOf(tx: Tx, actor: Actor, store: ReplayStore, source: CashSource, onlineId: unknown, direction: 'left from' | 'went into'): Promise<string | Refused> {
  const found = await v1FundingAccount(tx, actor, store, {
    v1Account: source === 'office' ? 'office' : source === 'online' ? text(onlineId) : null,
    method: source === 'online' ? 'online' : 'cash',
    direction,
  });
  if ('refused' in found) return found;
  const account = await moneyAccountsRepo.getById(tx, actor.orgId, found.moneyAccountId);
  if (account?.storeId !== store.storeId) return { refused: `money account not linked: the account the money ${direction} belongs to another store in v2` };
  return found.moneyAccountId;
}

export const cashRequestKind: ReplayKind = {
  kind: 'cash_request',
  label: 'Cash requests',
  order: 35,

  listV1: async (lister: V1Lister, store: ReplayStore, from: string, to: string) =>
    (await listCashRequestDocs(lister, store, from, to)).sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || a.path.localeCompare(b.path)),

  v1Amount(doc) {
    const released = moneyOf(doc.data['releasedAmount']);
    return released !== null && compare(released, ZERO) > 0 ? released : null;
  },

  v1BusinessDate: dateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, ctx: ReplayContext): Promise<Landed | Refused> {
    const data = doc.data;
    const verdict = classifyCashRequest(data);
    if (verdict.unknown.length > 0) return { refused: `unknown v1 field ${verdict.unknown.join(', ')}` };
    if (verdict.state === 'no_money') return { refused: `${NO_MONEY_IN_V1}: v1 shows this request as ${verdict.status}` };
    if (verdict.state === 'voided') return { refused: `${VOIDED_IN_V1}: the release was taken back in v1 and not made again` };
    if (verdict.state === 'refused' || !verdict.source) return { refused: verdict.problem ?? 'v1 names no release source' };

    const day = normaliseBusinessDate(data[CASH_REQUEST_DATE_FIELD]);
    if (!day) return { refused: 'date is not a real date' };
    const released = moneyOf(data['releasedAmount'])!;
    const amount = String(released);

    const uid = text(data['requesterUid']);
    const link = uid ? accountLinkFor(await masterLinksRepo.linksFor(tx, actor.orgId, 'person'), uid, store.v1StoreId) : undefined;
    if (!link) return { refused: `asker not linked: ${text(data['requesterName']) ?? 'the person v1 names'} has no v2 person for their old login (scripts/replay-requesters.ts links it)` };

    const from = await accountOf(tx, actor, store, verdict.source, data['releaseAccountId'], 'left from');
    if (typeof from !== 'string') return from;

    const back = moneyOf(data['returnAmount']);
    const returned = back !== null && compare(back, ZERO) > 0 ? back : null;
    const stated = normaliseBusinessDate(data['returnedDayKey']);
    const returnDay = stated && stated.localeCompare(day) > 0 ? stated : day;
    let into: string | null = null;
    if (returned) {
      const found = await accountOf(tx, actor, store, verdict.returnTarget!, data['returnAccountId'], 'went into');
      if (typeof found !== 'string') return found;
      into = found;
    }

    const { id } = await createCashRequest(tx, actor, { storeId: store.storeId, requestedFor: link.v2Id, purpose: text(data['purpose']) ?? DEFAULT_PURPOSE, amount, on: day });
    await decideCashRequest(tx, actor, { requestId: id, decision: 'approve', amount, on: day });
    await releaseCashRequest(tx, actor, { requestId: id, amount, fromMoneyAccountId: from, on: day }, { alreadyReleased: true });
    if (returned && into) {
      await settleCashRequest(tx, actor, { requestId: id, returnedAmount: String(returned), toMoneyAccountId: into, on: returnDay, settleId: replayUuid(`${actor.orgId}|cash_request|${doc.path}|return`) });
    }

    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'replay.cash_request_landed',
      storeId: store.storeId,
      entityId: id,
      before: null,
      after: { v1Path: doc.path, businessDate: day, v1Amount: amount, returned: returned ? String(returned) : null, returnedOn: returned ? returnDay : null, personId: link.v2Id, v1Kept: verdict.kept },
      source: 'manual',
    });

    const rounded = [data['releasedAmount'], data['returnAmount']].some((v) => typeof v === 'number' && Number.isFinite(v) && moneyFromLegacyFloat(v).rounded);
    return {
      v2Table: 'cash_requests',
      v2Id: id,
      v1Checks: {
        v1Status: verdict.status,
        ...(verdict.source === 'cashier' && data['releaseCashSourceMode'] === 'envelope' ? { envelope: true } : {}),
        ...(returned && ctx.runTo && returnDay.localeCompare(ctx.runTo) > 0 ? { [RETURN_AFTER_RUN_FLAG]: true } : {}),
        ...(rounded ? { [SUB_CENTAVO_FLAG]: true } : {}),
      },
    };
  },

  v2Totals(tx, orgId, input) {
    return v1ReplayRepo.cashRequestTotalsOfLinks(tx, orgId, input);
  },

  async wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string): Promise<'wiped' | WipeBlocked> {
    if (link.v2Table !== 'cash_requests' || !link.v2Id) return { blocked: 'the link does not name a cash request' };
    const [req] = await cashRequestsRepo.lockForSpend(tx, actor.orgId, [link.v2Id]);
    if (!req || req.status === 'cancelled') return 'wiped';
    if (req.approvedBy !== actor.personId || req.releasedBy !== actor.personId) return { blocked: 'that cash request was not made by the replay, so it is left alone' };
    await authorize(tx, actor, 'approve_expense', { storeId: req.storeId });
    const entries = await v1ReplayRepo.cashRequestEntries(tx, actor.orgId, req.id);
    if (entries.some((e) => e.postedBy !== actor.personId)) return { blocked: 'a person returned, charged or reversed money on that cash request after the replay, so it is left alone' };
    const spent = money((await cashRequestsRepo.floatPositionOf(tx, actor.orgId, req.id)).spent);
    if (compare(spent, ZERO) !== 0 || (await v1ReplayRepo.liveSpendsOfCashRequest(tx, actor.orgId, req.id)) > 0) {
      return { blocked: 'money is still spent from that cash request; run the wipe of expenses, supplier payments and advances first' };
    }
    // The return first, then the release it came from.
    for (const e of [...entries].sort((a, b) => Number(b.sourceType === 'cash_request_return') - Number(a.sourceType === 'cash_request_return'))) {
      if (e.status === 'reversed' || e.reversal) continue;
      await reverseEntry(tx, {
        entryId: e.id,
        reason: `Withdrawn by the v1 replay wipe (run ${runId})`,
        reversedBy: actor.personId,
        idempotencyKey: `cash-request:${e.id}:wipe`,
        ...(e.periodStatus !== 'open' ? { reversalDate: toBusinessDate() } : {}),
      });
    }
    await cashRequestsRepo.update(
      tx,
      actor.orgId,
      req.id,
      { status: 'cancelled', approvedAmount: null, approvedBy: null, decidedOn: null, releasedFromMoneyAccountId: null, releasedOn: null, releasedBy: null, rejectReason: `Withdrawn by the v1 replay wipe (run ${runId})` },
      ['released', 'liquidated'],
    );
    return 'wiped';
  },
};

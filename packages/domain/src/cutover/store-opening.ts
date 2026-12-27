/**
 * DEF-1086 — per-store opening balances for a store that joins the books after the company's
 * first opening has already been posted.
 *
 * The first company opening (`opening.ts`) and clean start are completely unchanged.
 * This module allows a store with NO posted opening yet to enter, value stock, and post its own
 * store-scoped opening balances through the same `3900` opening balance equity account, dated in
 * an open fiscal period, with the same `run_cutover` capability and `cutover.opening_entry` audit.
 */
import { authorize, type Actor } from '@shareat/auth';
import { compare, decimal, isZero, money, ZERO, type Money } from '@shareat/core/money';
import { parseBusinessDate } from '@shareat/core/datetime';
import { auditLogRepo, cutoverRepo, journalRepo, stockLayersRepo, storesRepo, type Tx } from '@shareat/db';
import { CUTOVER_FIGURE_RULES } from '../field-rules/cutover';
import { assertFieldRules } from '../shared/field-rules-assert';
import { parseMoneyInput } from '../shared/money-input';
import { gone, refuse } from '../shared/refusal';
import { closedStockPeriodSentence } from '../stock/period-guard';
import { quantity as toQuantity, toThousandths } from '../stock/quantity';
import { recordMovement, withSoldOutBatch } from '../stock/record-movement';
import { OPENING_EQUITY_CODE, OPENING_SOURCE_TYPE } from './opening';
import { itemKindsOf, openingStockKey, planOpeningStock } from './opening-stock';

const INVENTORY_CODES = new Set(['1310', '1320', '1330']);

/** Closed allow-list of typed accounts for a store joining after the company books opened. */
export const STORE_OPENING_TYPED_ACCOUNTS = new Set([
  '1110', '1120', '1130', '1140', // money accounts
  '1210', '1230', '1250',         // receivables / employee advances / inter-store receivable
  '1400',                         // prepaids
  '1510',                         // fixed assets (at net book value)
  '2110', '2150', '2400',         // AP / inter-store payable / store loans
]);

/** Pure check: returns a user-facing refusal sentence, or null when allowed. */
export function checkStoreOpeningAccount(accountCode: string): string | null {
  if (INVENTORY_CODES.has(accountCode)) {
    return 'Inventory opens from the count: enter the count, then value the store count.';
  }
  if (accountCode === '1590') {
    return 'Assets open at net book value (bible row 109), so accumulated depreciation (1590) opens at zero.';
  }
  if (accountCode === OPENING_EQUITY_CODE) {
    return '3900 is the balancing leg of every opening figure, not a figure of its own.';
  }
  if (accountCode === '2120') {
    return '2120 (goods received, not yet invoiced) cannot be opened by a store opening figure.';
  }
  if (accountCode === '1340') {
    return '1340 (inventory in transit) cannot be opened by a store opening figure.';
  }
  if (!STORE_OPENING_TYPED_ACCOUNTS.has(accountCode)) {
    return `Account ${accountCode} is company-wide or not allowed in a store opening. Enter only this store's own money accounts, stock, assets, prepaids, and what it owes or is owed.`;
  }
  return null;
}

async function assertStoreOpeningEligible(tx: Tx, orgId: string, storeId: string): Promise<{ name: string }> {
  const store = await storesRepo.getById(tx, orgId, storeId);
  if (!store) throw gone(`storeOpening: store ${storeId} not found in org ${orgId}`, 'store');
  const orgOpened = await cutoverRepo.openingPosted(tx, orgId);
  if (!orgOpened.posted) {
    throw refuse(
      `storeOpening: company books are not open yet for org ${orgId}`,
      'The company books have not opened yet. Use the first company opening balance screen instead.',
    );
  }
  const storeOpened = await cutoverRepo.storeOpeningPosted(tx, orgId, storeId);
  if (storeOpened.posted) {
    throw refuse(
      `storeOpening: store ${storeId} already has a posted opening on ${storeOpened.entryDate}`,
      `${store.name} already has a posted opening (dated ${storeOpened.entryDate}). Use an ordinary adjustment or reversal instead.`,
    );
  }
  return { name: store.name };
}

async function assertOpenPeriod(tx: Tx, orgId: string, entryDate: string) {
  try {
    parseBusinessDate(entryDate);
  } catch {
    throw refuse(`storeOpening: invalid entry date ${JSON.stringify(entryDate)}`, 'Enter a valid date (YYYY-MM-DD).');
  }
  const period = await journalRepo.findPeriodForDate(tx, orgId, entryDate);
  if (!period) {
    throw refuse(
      `storeOpening: no fiscal period covers ${entryDate}`,
      `No fiscal period covers ${entryDate}. Create an open fiscal period first.`,
    );
  }
  if (period.status !== 'open') {
    throw refuse(
      `storeOpening: fiscal period covering ${entryDate} is ${period.status}`,
      `The fiscal period covering ${entryDate} is ${period.status}. A store opening must be dated in an open period.`,
    );
  }
  return period;
}

async function resolveLines(
  tx: Tx,
  orgId: string,
  lines: { accountCode: string; storeId: string; debit?: Money; credit?: Money; partyType?: string | null; partyId?: string | null; lineMemo: string }[],
) {
  const out = [];
  let lineNo = 1;
  for (const l of lines) {
    out.push({
      accountId: await journalRepo.resolveAccountId(tx, orgId, l.accountCode),
      lineNo: lineNo++,
      storeId: l.storeId,
      debit: l.debit ?? ZERO,
      credit: l.credit ?? ZERO,
      partyType: l.partyType ?? null,
      partyId: l.partyId ?? null,
      lineMemo: l.lineMemo,
      channelId: null,
    });
  }
  return out;
}

export interface StoreOpeningFigureInput {
  accountCode: string;
  storeId: string;
  direction: string;
  amount: string;
  partyType?: string | null;
  partyId?: string | null;
  memo?: string | null;
  entryDate: string;
}

export async function addStoreOpeningFigure(
  tx: Tx,
  actor: Actor,
  input: StoreOpeningFigureInput,
): Promise<{ entryId: string }> {
  await authorize(tx, actor, 'run_cutover', { storeId: input.storeId });
  assertFieldRules(CUTOVER_FIGURE_RULES, {
    accountCode: input.accountCode,
    storeId: input.storeId,
    direction: input.direction,
    amount: input.amount,
  });
  const direction = input.direction.trim() as 'debit' | 'credit';

  await cutoverRepo.lockOpeningShared(tx, actor.orgId);
  await cutoverRepo.lockStoreOpening(tx, input.storeId);
  await assertStoreOpeningEligible(tx, actor.orgId, input.storeId);

  const accountErr = checkStoreOpeningAccount(input.accountCode);
  if (accountErr) throw refuse(`addStoreOpeningFigure: ${accountErr}`, accountErr);

  const amount = parseMoneyInput(input.amount, 'addStoreOpeningFigure: the amount', 'This amount');
  if (compare(amount, ZERO) <= 0) {
    throw refuse('addStoreOpeningFigure: amount must be positive', 'An opening figure has to be greater than zero.');
  }
  const period = await assertOpenPeriod(tx, actor.orgId, input.entryDate);
  const memo = input.memo?.trim() || `Store opening balance — ${input.accountCode}`;
  const key = `store-opening:${actor.orgId}:${input.storeId}:${input.accountCode}:${input.partyId ?? ''}`;

  const { id: entryId, created } = await journalRepo.insertDraftEntry(tx, {
    orgId: actor.orgId,
    entryDate: input.entryDate,
    periodId: period.id,
    memo,
    sourceType: OPENING_SOURCE_TYPE,
    sourceId: `${actor.orgId}:${input.storeId}:${input.accountCode}:${input.partyId ?? ''}`,
    idempotencyKey: key,
  });

  if (created) {
    await journalRepo.insertLines(
      tx,
      entryId,
      await resolveLines(tx, actor.orgId, [
        {
          accountCode: input.accountCode,
          storeId: input.storeId,
          ...(direction === 'debit' ? { debit: amount } : { credit: amount }),
          ...(input.partyId ? { partyType: input.partyType ?? null, partyId: input.partyId } : {}),
          lineMemo: memo,
        },
        {
          accountCode: OPENING_EQUITY_CODE,
          storeId: input.storeId,
          ...(direction === 'debit' ? { credit: amount } : { debit: amount }),
          lineMemo: memo,
        },
      ]),
    );
  } else {
    const existing = (await journalRepo.findLinesForEntryWithAccountCodes(tx, entryId)).find(
      (l) => l.accountCode === input.accountCode,
    );
    if (existing) {
      const existingDebit = money(existing.debit);
      const existingIsDebit = compare(existingDebit, ZERO) > 0;
      const existingAmount = existingIsDebit ? existingDebit : money(existing.credit);
      if (compare(existingAmount, amount) !== 0 || existingIsDebit !== (direction === 'debit')) {
        const sentence = `That figure is already entered as ${existingAmount} ${existingIsDebit ? 'Dr' : 'Cr'}. Remove it first, then enter the new amount.`;
        throw refuse(`addStoreOpeningFigure: ${sentence}`, sentence);
      }
    }
  }
  return { entryId };
}

export async function removeStoreOpeningFigure(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; entryId: string },
): Promise<void> {
  await authorize(tx, actor, 'run_cutover', { storeId: input.storeId });
  await cutoverRepo.lockOpeningShared(tx, actor.orgId);
  await cutoverRepo.lockStoreOpening(tx, input.storeId);
  await assertStoreOpeningEligible(tx, actor.orgId, input.storeId);

  const entry = await journalRepo.findEntryById(tx, input.entryId);
  if (!entry || entry.orgId !== actor.orgId) {
    throw gone(`removeStoreOpeningFigure: entry ${input.entryId} does not exist`, 'opening figure');
  }
  if (entry.sourceType !== OPENING_SOURCE_TYPE || entry.status !== 'draft') {
    throw refuse(
      'removeStoreOpeningFigure: entry is not a draft opening figure',
      'Only a draft store opening figure can be removed.',
    );
  }
  if (await cutoverRepo.storeDraftHasOtherStoreLine(tx, actor.orgId, input.entryId, input.storeId)) {
    throw refuse(
      'removeStoreOpeningFigure: entry belongs to another store',
      'That opening figure belongs to another store.',
    );
  }
  await cutoverRepo.deleteDraftEntry(tx, actor.orgId, input.entryId);
}

export async function valueStoreOpeningStock(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; entryDate: string },
): Promise<{ entryId: string; byAccount: { code: string; amount: string }[] } | null> {
  await authorize(tx, actor, 'run_cutover', { storeId: input.storeId });
  await cutoverRepo.lockOpeningShared(tx, actor.orgId);
  await cutoverRepo.lockStoreOpening(tx, input.storeId);
  const { name: storeName } = await assertStoreOpeningEligible(tx, actor.orgId, input.storeId);
  const period = await assertOpenPeriod(tx, actor.orgId, input.entryDate);

  const rows = await cutoverRepo.countsForStore(tx, actor.orgId, input.storeId);
  const plan = planOpeningStock(rows, itemKindsOf(rows)).find((p) => p.storeId === input.storeId);
  if (plan && plan.unpriced.length > 0) {
    const shown = plan.unpriced.slice(0, 5).map((u) => u.name).join(', ');
    throw refuse(
      `valueStoreOpeningStock: ${plan.unpriced.length} counted item(s) at ${storeName} have no cost`,
      `${plan.unpriced.length} counted item(s) at ${storeName} have no cost: ${shown}.`,
    );
  }

  const key = openingStockKey(actor.orgId, input.storeId);
  const old = await journalRepo.findEntryByIdempotencyKey(tx, actor.orgId, key);
  if (old) await cutoverRepo.deleteDraftEntry(tx, actor.orgId, old.id);
  if (!plan || plan.accounts.length === 0) return null;

  const closed = await closedStockPeriodSentence(tx, actor.orgId, input.entryDate, 'opened');
  if (closed) throw refuse(`valueStoreOpeningStock: ${closed}`, closed);

  const { id: entryId } = await journalRepo.insertDraftEntry(tx, {
    orgId: actor.orgId,
    entryDate: input.entryDate,
    periodId: period.id,
    memo: `Opening stock — ${storeName}`,
    sourceType: OPENING_SOURCE_TYPE,
    sourceId: key,
    idempotencyKey: key,
  });
  const memo = `Opening stock — ${storeName}`;
  await journalRepo.insertLines(
    tx,
    entryId,
    await resolveLines(tx, actor.orgId, [
      ...plan.accounts.map((a) => ({ accountCode: a.code, storeId: input.storeId, debit: money(a.amount), lineMemo: memo })),
      { accountCode: OPENING_EQUITY_CODE, storeId: input.storeId, credit: money(plan.total), lineMemo: memo },
    ]),
  );
  return { entryId, byAccount: plan.accounts };
}

export async function postStoreOpeningBalances(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; entryDate: string },
): Promise<{ posted: number; entryIds: string[] }> {
  await authorize(tx, actor, 'run_cutover', { storeId: input.storeId });
  await cutoverRepo.lockOpeningShared(tx, actor.orgId);
  // Exclusive per-store lock: two concurrent Post presses serialize, and the second sees posted === true.
  await cutoverRepo.lockStoreOpening(tx, input.storeId);

  const { name: storeName } = await assertStoreOpeningEligible(tx, actor.orgId, input.storeId);
  await assertOpenPeriod(tx, actor.orgId, input.entryDate);

  const drafts = await cutoverRepo.storeOpeningDrafts(tx, actor.orgId, input.storeId);
  if (drafts.length === 0) {
    throw refuse('postStoreOpeningBalances: no draft figures to post', `There are no opening figures to post for ${storeName}.`);
  }

  const entryIds = [...new Set(drafts.map((d) => d.id))];
  for (const id of entryIds) {
    if (await cutoverRepo.storeDraftHasOtherStoreLine(tx, actor.orgId, id, input.storeId)) {
      throw refuse(
        `postStoreOpeningBalances: draft ${id} touches another store`,
        `An opening figure for ${storeName} includes another store. Remove it and re-enter it for ${storeName} only.`,
      );
    }
  }
  for (const d of drafts) {
    if (d.entryDate !== input.entryDate) {
      throw refuse(
        `postStoreOpeningBalances: draft ${d.id} is dated ${d.entryDate}, not ${input.entryDate}`,
        `Every opening figure for ${storeName} must be dated ${input.entryDate} (found ${d.entryDate}).`,
      );
    }
    if (!STORE_OPENING_TYPED_ACCOUNTS.has(d.accountCode) && !INVENTORY_CODES.has(d.accountCode)) {
      const msg = checkStoreOpeningAccount(d.accountCode) ?? `Account ${d.accountCode} is not allowed in a store opening.`;
      throw refuse(`postStoreOpeningBalances: ${msg}`, msg);
    }
  }

  const residual = money(await cutoverRepo.storeOpeningEquityResidual(tx, actor.orgId, input.storeId));
  if (!isZero(residual)) {
    throw refuse(
      `postStoreOpeningBalances: 3900 carries ${residual} for store ${input.storeId}`,
      `Opening balance equity (3900) for ${storeName} still carries ₱${residual}. It must net to 0.00 before posting.`,
    );
  }

  const drift = money(await cutoverRepo.trialBalanceDrift(tx, actor.orgId));
  if (!isZero(drift)) {
    throw refuse(
      `postStoreOpeningBalances: ledger drift ${drift}`,
      `Debits and credits differ by ₱${drift} across the ledger. Nothing was posted.`,
    );
  }

  if (await cutoverRepo.storeCountedButUnlocked(tx, actor.orgId, input.storeId)) {
    throw refuse(
      `postStoreOpeningBalances: stock count for ${input.storeId} is not locked`,
      `The stock count at ${storeName} is not saved and locked yet.`,
    );
  }

  // Write opening stock movements & FIFO layers for this store if it has counted stock.
  const rows = await cutoverRepo.countsForStore(tx, actor.orgId, input.storeId);
  if (rows.some((r) => toThousandths(toQuantity(r.quantity)) > 0n)) {
    if (await cutoverRepo.storeOpeningStockMovementsExist(tx, actor.orgId, input.storeId)) {
      throw refuse(
        'postStoreOpeningBalances: opening stock movements already exist for store',
        `Opening stock has already been written for ${storeName}.`,
      );
    }
    const plan = planOpeningStock(rows, itemKindsOf(rows)).find((p) => p.storeId === input.storeId);
    const stockDraft = await journalRepo.findEntryByIdempotencyKey(tx, actor.orgId, openingStockKey(actor.orgId, input.storeId));
    if (plan && plan.unpriced.length > 0) {
      throw refuse(
        `postStoreOpeningBalances: unpriced stock at ${storeName}`,
        `Some counted items at ${storeName} have no cost. Price them and value the count again.`,
      );
    }
    const draftLines = stockDraft ? await journalRepo.findLinesForEntryWithAccountCodes(tx, stockDraft.id) : [];
    const have = new Map<string, string>();
    for (const l of draftLines) {
      if (l.accountCode !== OPENING_EQUITY_CODE) have.set(l.accountCode, String(l.debit));
    }
    const same =
      plan !== undefined &&
      plan.accounts.length === have.size &&
      plan.accounts.every((a) => have.has(a.code) && money(have.get(a.code)!) === money(a.amount));
    if (!stockDraft || !same) {
      throw refuse(
        `postStoreOpeningBalances: stock draft does not match count for ${storeName}`,
        `${storeName}'s count changed after it was valued: value the count again before posting.`,
      );
    }
    const movedAt = new Date(`${input.entryDate}T00:00:00Z`);
    await withSoldOutBatch(tx, async () => {
      for (const r of rows) {
        const q = toQuantity(r.quantity);
        if (toThousandths(q) === 0n) continue;
        const cost = decimal(r.unitCost!, '14,4');
        const mv = await recordMovement(tx, {
          orgId: actor.orgId,
          storeId: r.storeId,
          locationId: r.locationId,
          itemId: r.itemId,
          movedAt,
          quantity: q,
          kind: 'opening',
          sourceType: 'opening_count',
          sourceId: r.id,
          journalEntryId: stockDraft.id,
          createdBy: actor.personId,
        });
        await stockLayersRepo.createLayer(tx, {
          orgId: actor.orgId,
          storeId: r.storeId,
          itemId: r.itemId,
          receivedAt: movedAt,
          quantity: q,
          unitCost: cost,
          source: 'opening',
          sourceId: r.id,
          movementId: mv.id,
        });
      }
    });
  }

  for (const id of entryIds) await journalRepo.postDraftEntry(tx, id, actor.personId);

  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'cutover.opening_entry',
    storeId: input.storeId,
    entityId: input.storeId,
    before: null,
    after: { storeId: input.storeId, entryDate: input.entryDate, entriesPosted: entryIds.length, entryIds, scope: 'store' },
    source: 'web',
  });

  return { posted: entryIds.length, entryIds };
}

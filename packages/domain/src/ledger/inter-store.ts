/**
 * ⭐ T-369 S8 (DEF-551) and S8b (DEF-556) — what one store owes another when a store's document moves money
 * through ANOTHER store's money account, in either direction. `docs/tasks/369-unwired-money-screens.md` §S8/§S8b.
 *
 * `balanceOf()` reads a non-1140 money account as `journal_lines.store_id = account.storeId`, so the credit to a
 * safe has to sit at the SAFE's store. Then each store's own lines no longer net to zero: the paying store gave
 * up cash that was not its debt and the owing store's liability was discharged with someone else's money. That
 * is the same fact the channel-settlement loan deduction records (`channel-settlements/index.ts`, "the PAYING
 * store ... is owed (DR 1250) ... the OWNING store ... now owes the paying store instead (CR 2150)"), with the
 * same account pair money-transfers and commissary use. Invariant 6's reciprocal finding already watches
 * Σ1250 = Σ2150.
 *
 * ⚠️ `partyId` on both lines is the OTHER store's CODE, never its database id (`moneyTransfersRepo.storeCodes`).
 */
import { authorize, type Actor } from '@shareat/auth';
import { fromCentavos, toCentavos } from '@shareat/core/money';
import { advisoryLocksRepo, journalRepo, moneyAccountsRepo, moneyTransfersRepo, type Tx } from '@shareat/db';
import { internalFault } from '../shared/refusal-leaf';
import { refuse } from '../shared/refusal';
import { lineAmount, type PostEntryLine } from './post-entry';

/** Inter-store due-from / due-to, both `requires_party` with `party_type = 'store'`. */
const DUE_FROM_STORE = '1250';
const DUE_TO_STORE = '2150';

export interface InterStoreInput {
  /** The store the debt (or expense) belongs to — its liability/expense lines stay here. */
  owingStoreId: string;
  /** Lines whose money credits already carry their own `storeId` (the account's store). */
  lines: PostEntryLine[];
  /** The entry's memo, quoted in the pair's line memos. */
  memo: string;
}

/** A pair of stores whose 1250/2150 balance a writer is about to move. Unordered. */
export type StorePair = readonly [string, string];

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * DEF-943 - take the store-pair lock for every pair, in key order (the order `lockLoanLegPairs` uses), skipping a "pair" of one store.
 * Lock order everywhere: pair locks first, then loan rows and account draw locks. A writer that learns its pair only after taking a draw
 * lock inverts that order and can deadlock against a transfer that holds the pair and wants the same draw lock. Call this at the top of the
 * writer, inside its transaction, BEFORE its first draw / loan-row lock. A multi-document transaction passes ALL its pairs in one call.
 */
export async function lockInterStorePairs(tx: Tx, pairs: Iterable<StorePair>): Promise<void> {
  const byKey = new Map<string, StorePair>();
  for (const [a, b] of pairs) if (a !== b) byKey.set([a, b].sort().join(':'), [a, b]);
  for (const key of [...byKey.keys()].sort((x, y) => x.localeCompare(y))) {
    const [a, b] = byKey.get(key)!;
    await advisoryLocksRepo.lockInterStorePair(tx, a, b);
  }
}

const pairKey = (a: string, b: string) => [a, b].sort().join(':');

/**
 * DEF-1032 - a writer whose pairs are named by rows that can change (a draft's payments, a person's agreements) reads them, locks them, then reads them
 * AGAIN: the first lock may have waited behind a transfer for a long time. A pair that only shows up on the second read cannot be locked now (the pair
 * locks already held may sit above its key, and taking it out of order can deadlock), so the writer refuses with a retry sentence. Nothing else is held
 * yet, so the refusal costs nothing.
 */
export async function lockPairsStable(tx: Tx, find: () => Promise<StorePair[]>): Promise<void> {
  const first = await find();
  await lockInterStorePairs(tx, first);
  if (first.length === 0) return;
  const held = new Set(first.map(([a, b]) => pairKey(a, b)));
  for (const [a, b] of await find()) {
    if (a !== b && !held.has(pairKey(a, b))) {
      throw refuse('lockPairsStable: the set of store pairs changed while the pair lock was awaited.', 'Something changed while this was being saved. Please try again.');
    }
  }
}

/**
 * DEF-1032 - the pairs an ORIGINAL entry's 1250/2150 legs sit between: every pair among the stores those legs name, so never short of one (a three-store
 * entry also yields the one pair that has no leg; locking it only makes a transfer between those two stores wait). Posted lines never change, so one read is final.
 */
export function pairsOfLines(lines: readonly { accountCode: string; storeId?: string | null }[]): StorePair[] {
  const stores = [
    ...new Set(lines.filter((l) => (l.accountCode === DUE_FROM_STORE || l.accountCode === DUE_TO_STORE) && l.storeId).map((l) => l.storeId as string)),
  ].sort();
  const pairs: StorePair[] = [];
  for (const [i, a] of stores.entries()) for (const b of stores.slice(i + 1)) pairs.push([a, b]);
  return pairs;
}

/**
 * DEF-1032 - a VOID reverses 1250/2150 the original posted, so it takes the same pair locks the writer took (`lockInterStorePairs`, key order), read from
 * the original entries' own legs. Call it at the top of the void, inside its transaction, before its first draw / row lock (the order the writer used, so a
 * void and a transfer cannot wait on each other). A same-store entry has no legs and locks nothing.
 */
export async function lockPairsOfEntries(tx: Tx, entryIds: readonly (string | null | undefined)[]): Promise<void> {
  const pairs: StorePair[] = [];
  for (const id of new Set(entryIds)) {
    if (id) pairs.push(...pairsOfLines(await journalRepo.findLinesForEntryWithAccountCodes(tx, id)));
  }
  await lockInterStorePairs(tx, pairs);
}

/** The pairs `owingStoreId` forms with the stores of the named money accounts (plain reads, no lock). A blank or malformed id is skipped - the writer's own checks judge it later. */
export async function pairsForAccounts(
  tx: Tx,
  orgId: string,
  owingStoreId: string,
  accountIds: readonly (string | null | undefined)[],
): Promise<StorePair[]> {
  const pairs: StorePair[] = [];
  for (const id of new Set(accountIds)) {
    if (!id || !UUID_SHAPE.test(id)) continue;
    const account = await moneyAccountsRepo.getById(tx, orgId, id);
    if (account && account.storeId !== owingStoreId) pairs.push([owingStoreId, account.storeId]);
  }
  return pairs;
}

/** DEF-943 - `lockInterStorePairs` for a writer whose other store is its money account's store. */
export async function lockPairForAccount(tx: Tx, orgId: string, owingStoreId: string, accountId: string | null | undefined): Promise<void> {
  await lockInterStorePairs(tx, await pairsForAccounts(tx, orgId, owingStoreId, [accountId]));
}

/**
 * For each store P other than `owingStoreId`, by what P's own lines net to (debit − credit):
 *
 *   a CREDIT X — money LEFT P for the owing store's document (a payout, an AP or loan payment, an expense):
 *     DR 1250 at P (party = the owing store's code) and CR 2150 at the owing store (party = P's code), each X —
 *     P is owed by the owing store;
 *   a DEBIT X — money LANDED at P for the owing store's document (a collection, a loan drawn into P's safe):
 *     DR 1250 at the owing store (party = P's code) and CR 2150 at P (party = the owing store's code), each X —
 *     P is holding the owing store's money, so P owes it (T-369 S8b, DEF-556);
 *   exactly zero — no pair.
 *
 * Either way every store's own lines net to zero again and the org total (and Σ1250 = Σ2150) is untouched. Each
 * store's sign is decided on its own, so one entry can carry a paying store and a receiving store.
 *
 * Returns `lines` ITSELF (`===`) when no store needs a pair, so the same-store shape is byte-identical and costs
 * no query. Lines with no `storeId` belong to no store and are left alone. Money is summed in integer centavos
 * (bible §2.5), never `Number`.
 */
export async function withInterStoreLegs(
  tx: Tx,
  orgId: string,
  input: InterStoreInput,
): Promise<PostEntryLine[]> {
  const { owingStoreId, lines, memo } = input;

  // Net (debit − credit) per store other than the owing one, in first-seen order.
  const net = new Map<string, bigint>();
  for (const [index, line] of lines.entries()) {
    const storeId = line.storeId ?? null;
    if (storeId === null || storeId === owingStoreId) continue;
    // T-371 S3 — the same mint postEntry applies, so a malformed figure is refused in words here, not as a TypeError.
    const debit = lineAmount(line.debit, 'debit', index, line.accountCode, 'withInterStoreLegs');
    const credit = lineAmount(line.credit, 'credit', index, line.accountCode, 'withInterStoreLegs');
    const delta = toCentavos(debit) - toCentavos(credit);
    net.set(storeId, (net.get(storeId) ?? 0n) + delta);
  }

  const others = [...net].filter(([, delta]) => delta !== 0n);
  if (others.length === 0) return lines;

  const codes = await moneyTransfersRepo.storeCodes(tx, orgId, [owingStoreId, ...others.map(([storeId]) => storeId)]);
  const owingCode = codes.get(owingStoreId);
  if (!owingCode) throw internalFault(`withInterStoreLegs: store ${owingStoreId} has no code to name on an inter-store line`);

  const pairs: PostEntryLine[] = [];
  for (const [storeId, delta] of others) {
    const otherCode = codes.get(storeId);
    if (!otherCode) throw internalFault(`withInterStoreLegs: store ${storeId} has no code to name on an inter-store line`);
    const left = delta < 0n; // money left this store
    const amount = fromCentavos(left ? -delta : delta);
    pairs.push(
      {
        accountCode: DUE_FROM_STORE,
        storeId: left ? storeId : owingStoreId,
        debit: amount,
        partyType: 'store',
        partyId: left ? owingCode : otherCode,
        lineMemo: `Due from ${left ? owingCode : otherCode} — ${memo}`,
      },
      {
        accountCode: DUE_TO_STORE,
        storeId: left ? owingStoreId : storeId,
        credit: amount,
        partyType: 'store',
        partyId: left ? otherCode : owingCode,
        lineMemo: `Due to ${left ? otherCode : owingCode} — ${memo}`,
      },
    );
  }
  return [...lines, ...pairs];
}

/**
 * ⭐ T-369 S9 addendum A1 (DEF-573) — undoing a posting that moved ANOTHER store's money moves it again, so the
 * void needs `transfer_funds` at every OTHER store the original entry's lines touch, on top of the document's own
 * void capability at the document's store. Same-store voids are unchanged: nothing else is asked.
 *
 * Detection is the original entry's LINES (every non-null `storeId` that is not the document's), not the 1250/2150
 * pair: the line names the store itself, a store that netted to zero got no pair but its money lines still move, an
 * expense can draw on several stores' wallets, and a caller-named loan entry has no account column to read. Lines
 * with no `storeId` belong to no store and are skipped. Stores are asked in sorted order so the first refusal is
 * deterministic, and `authorize`'s own error comes out unchanged (the capability is kept — nothing wraps it).
 *
 * No query of its own: callers pass `journalRepo.findLinesForEntryWithAccountCodes(tx, entryId)`. The first
 * parameter list is the honest `(tx, actor, …)` of a function that authorizes.
 */
export async function authorizeOtherStores(
  tx: Tx,
  actor: Actor,
  input: { lines: readonly { storeId?: string | null }[]; documentStoreId: string },
): Promise<void> {
  const others = [
    ...new Set(
      input.lines
        .map((l) => l.storeId ?? null)
        .filter((id): id is string => id !== null && id !== input.documentStoreId),
    ),
  ].sort();
  for (const storeId of others) {
    await authorize(tx, actor, 'transfer_funds', { storeId });
  }
}

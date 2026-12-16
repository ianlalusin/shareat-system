/**
 * T-725 R0 - the match page's loaders (the pure maths is in match-rows.ts). Gate first (`run_legacy_replay`, an org capability), then the reads.
 */
import { authorize, type Actor } from '@shareat/auth';
import { masterLinksRepo, posV1Repo, v1ReplayRepo, type Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { buildMatchRows, type MatchRow, type V2Totals } from './match-rows';
import { REPLAY_KINDS } from './kinds';
import { accountLinkFor } from './sales-day';
import { isOrgKind, type ReplayUnit } from './types';

export { buildMatchRows, checkedByOf, type CheckMismatch, type CoveredRun, type MatchRow, type V2Totals } from './match-rows';

/**
 * The match page's rows. Gate first (`run_legacy_replay`, an org capability), then the reads. Store kinds are cut by the date range and the stores; ORG-WIDE kinds (loyalty, T-734 S5) are neither:
 * they are listed only when asked for by name, and give one row each.
 */
export async function loadMatch(
  tx: Tx,
  actor: Actor,
  input: { readonly from: string; readonly to: string; readonly storeIds?: readonly string[]; readonly kinds?: readonly string[] },
): Promise<MatchRow[]> {
  await authorize(tx, actor, 'run_legacy_replay');
  const kinds = (input.kinds && input.kinds.length > 0 ? input.kinds : Object.keys(REPLAY_KINDS).filter((k) => !isOrgKind(REPLAY_KINDS[k]!))).filter((k) => REPLAY_KINDS[k] !== undefined);
  const storeKinds = kinds.filter((k) => !isOrgKind(REPLAY_KINDS[k]!));
  const orgKinds = kinds.filter((k) => isOrgKind(REPLAY_KINDS[k]!));
  const links = [
    ...(storeKinds.length > 0 ? await v1ReplayRepo.listLinks(tx, actor.orgId, { kinds: storeKinds, ...(input.storeIds ? { storeIds: input.storeIds } : {}), from: input.from, to: input.to }) : []),
    ...(orgKinds.length > 0 ? await v1ReplayRepo.listLinks(tx, actor.orgId, { kinds: orgKinds }) : []),
  ];
  const v2: V2Totals[] = [];
  const units: Record<string, ReplayUnit | undefined> = {};
  for (const kind of kinds) {
    const k = REPLAY_KINDS[kind]!;
    units[kind] = k.unit ?? 'php';
    if (isOrgKind(k)) {
      const t = await k.v2Org(tx, actor.orgId);
      v2.push({ kind, storeId: null, businessDate: null, count: t.count, amount: t.amount, synced: t.synced });
      continue;
    }
    for (const t of await k.v2Totals(tx, actor.orgId, { ...(input.storeIds ? { storeIds: input.storeIds } : {}), from: input.from, to: input.to })) v2.push({ kind, ...t });
  }
  const live = await posV1Repo.listLiveLinks(tx, actor.orgId);
  const storeNames = new Map(live.map((s) => [s.storeId, s.storeName]));
  // T-732 S2: which v2 money account a v1 account id is, per store (a link made for the v1 store wins, the org-level one is the fallback), and which finished runs cover which kinds.
  const v1StoreOf = new Map(live.map((s) => [s.storeId, s.v1ErpStoreId ?? '']));
  const accountLinks = await masterLinksRepo.linksFor(tx, actor.orgId, 'money_account');
  const accountOf = (storeId: string, v1AccountId: string): string | undefined => accountLinkFor(accountLinks, v1AccountId, v1StoreOf.get(storeId) ?? '')?.v2Id;
  const coveredRuns = await v1ReplayRepo.finishedRunsOverlapping(tx, actor.orgId, input.from, input.to);
  return buildMatchRows({ links, v2, storeNames, builtKinds: new Set(Object.keys(REPLAY_KINDS)), coveredRuns, accountOf, units, orgKinds: new Set(orgKinds) });
}

/** The records behind a red cell: every refused or changed link of the store, day and kind, with its v1 path and reason. */
export async function loadCellRecords(
  tx: Tx,
  actor: Actor,
  input: { readonly kind: string; readonly storeId: string; readonly businessDate: string },
): Promise<{ v1Path: string; state: 'landed' | 'refused'; reason: string | null }[]> {
  await authorize(tx, actor, 'run_legacy_replay');
  const links = await v1ReplayRepo.listLinks(tx, actor.orgId, { kinds: [input.kind], storeIds: [input.storeId], from: input.businessDate, to: input.businessDate });
  return links.filter((l) => l.state === 'refused' || l.reason !== null).map((l) => ({ v1Path: l.v1Path, state: l.state, reason: l.reason }));
}

/** One GAP refusal: money v1 holds that v2 has no place for (the `gap.<field>` keys of the refused links). The list Ian decides from. */
export interface GapRow {
  readonly field: string;
  readonly storeId: string;
  readonly storeName: string;
  readonly businessDate: string;
  /** Pesos as v1 holds them, or a plain word when v1's value was not a number. */
  readonly amount: string;
}

/** Every GAP refusal in the range, across all stores and days, oldest first. */
export async function loadGaps(
  tx: Tx,
  actor: Actor,
  input: { readonly from: string; readonly to: string; readonly storeIds?: readonly string[] },
): Promise<GapRow[]> {
  await authorize(tx, actor, 'run_legacy_replay');
  const links = await v1ReplayRepo.listLinks(tx, actor.orgId, { kinds: ['sales_day', 'supplier_invoice', 'expense', 'supplier_payment'], ...(input.storeIds ? { storeIds: input.storeIds } : {}), from: input.from, to: input.to });
  const storeNames = new Map((await posV1Repo.listLiveLinks(tx, actor.orgId)).map((s) => [s.storeId, s.storeName]));
  return gapRowsOf(links, storeNames);
}

/** The pure half of `loadGaps`. */
export function gapRowsOf(links: readonly V1ReplayLinkRow[], storeNames: ReadonlyMap<string, string>): GapRow[] {
  const out: GapRow[] = [];
  for (const l of links) {
    if (l.state !== 'refused' || !l.storeId || !l.businessDate || !l.v1Checks) continue;
    for (const [key, value] of Object.entries(l.v1Checks)) {
      if (!key.startsWith('gap.')) continue;
      out.push({ field: key.slice(4), storeId: l.storeId, storeName: storeNames.get(l.storeId) ?? l.storeId, businessDate: l.businessDate, amount: String(value) });
    }
  }
  return out.sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a.storeName.localeCompare(b.storeName) || a.field.localeCompare(b.field));
}

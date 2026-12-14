/**
 * T-725 R0 - the match page's loaders (the pure maths is in match-rows.ts). Gate first (`run_legacy_replay`, an org capability), then the reads.
 */
import { authorize, type Actor } from '@shareat/auth';
import { posV1Repo, v1ReplayRepo, type Tx } from '@shareat/db';
import { buildMatchRows, type MatchRow, type V2Totals } from './match-rows';
import { REPLAY_KINDS } from './kinds';

export { buildMatchRows, type MatchRow, type V2Totals } from './match-rows';

/** The match page's rows. Gate first (`run_legacy_replay`, an org capability), then the reads. */
export async function loadMatch(
  tx: Tx,
  actor: Actor,
  input: { readonly from: string; readonly to: string; readonly storeIds?: readonly string[]; readonly kinds?: readonly string[] },
): Promise<MatchRow[]> {
  await authorize(tx, actor, 'run_legacy_replay');
  const kinds = input.kinds && input.kinds.length > 0 ? input.kinds : Object.keys(REPLAY_KINDS);
  const links = await v1ReplayRepo.listLinks(tx, actor.orgId, { kinds, ...(input.storeIds ? { storeIds: input.storeIds } : {}), from: input.from, to: input.to });
  const v2: V2Totals[] = [];
  for (const kind of kinds) {
    const k = REPLAY_KINDS[kind];
    if (!k) continue;
    for (const t of await k.v2Totals(tx, actor.orgId, { ...(input.storeIds ? { storeIds: input.storeIds } : {}), from: input.from, to: input.to })) v2.push({ kind, ...t });
  }
  const storeNames = new Map((await posV1Repo.listLiveLinks(tx, actor.orgId)).map((s) => [s.storeId, s.storeName]));
  return buildMatchRows({ links, v2, storeNames });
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

/** The stores the replay can read: the live POS-linked stores that carry a v1 ERP store id. Gated like the match. */
export async function listReplayStores(tx: Tx, actor: Actor): Promise<{ storeId: string; name: string }[]> {
  await authorize(tx, actor, 'run_legacy_replay');
  return (await posV1Repo.listLiveLinks(tx, actor.orgId)).filter((l) => l.v1ErpStoreId !== null).map((l) => ({ storeId: l.storeId, name: l.storeName }));
}

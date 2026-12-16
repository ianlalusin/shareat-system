/**
 * T-725 R0 - the match page's loaders (the pure maths is in match-rows.ts). Gate first (`run_legacy_replay`, an org capability), then the reads.
 */
import { authorize, type Actor } from '@shareat/auth';
import { posV1Repo, v1ReplayRepo, type Tx } from '@shareat/db';
import { buildMatchRows, type MatchRow, type V2Totals } from './match-rows';
import { DEFAULT_REPLAY_KINDS } from './constants';
import { REPLAY_KINDS } from './kinds';
import { isOrgKind, type ReplayUnit } from './types';

export { buildMatchRows, type MatchRow, type V2Totals } from './match-rows';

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
  const kinds = (input.kinds && input.kinds.length > 0 ? input.kinds : DEFAULT_REPLAY_KINDS).filter((k) => REPLAY_KINDS[k] !== undefined);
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
  const storeNames = new Map((await posV1Repo.listLiveLinks(tx, actor.orgId)).map((s) => [s.storeId, s.storeName]));
  return buildMatchRows({ links, v2, storeNames, units, orgKinds: new Set(orgKinds) });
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

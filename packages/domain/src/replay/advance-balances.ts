/** T-777 S7 ruling 15: each person's salary advance balance on a day, v1 against v2 at one store. READ ONLY. */
import { masterLinksRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import { fromCentavos, money, toCentavos } from '@shareat/core/money';
import { v1AdvanceBalances } from '../../../etl/src/replay/v1-advance-balance';
import { isExpectedRefusal } from './constants';
import { accountLinkFor } from './sales-day';
import { advanceKind, advanceRepaymentKind } from './staff-advance';
import type { ReplayStore, V1Lister } from './types';

export interface AdvanceBalanceDifference {
  readonly name: string;
  readonly v1: string;
  readonly v2: string;
  /** v2 minus v1. */
  readonly difference: string;
  /** How many of the person's v1 records are refused or waiting. */
  readonly open: number;
}

export interface AdvanceBalanceReport {
  readonly agree: number;
  readonly differ: readonly AdvanceBalanceDifference[];
}

const signed = (centavos: bigint): string => (centavos < 0n ? `-${fromCentavos(-centavos)}` : fromCentavos(centavos));

export async function compareAdvanceBalances(tx: Tx, orgId: string, store: ReplayStore, on: string, lister: V1Lister): Promise<AdvanceBalanceReport> {
  const from = '2000-01-01';
  const docs = [...(await advanceKind.listV1(lister, store, from, on)), ...(await advanceRepaymentKind.listV1(lister, store, from, on))];
  const personLinks = await masterLinksRepo.linksFor(tx, orgId, 'person');
  const keyOfStaff = (staffId: string) => accountLinkFor(personLinks, staffId, store.v1StoreId)?.v2Id ?? `v1:${staffId}`;

  const rows = new Map<string, { name: string; v1: bigint; v2: bigint; open: number }>();
  const row = (key: string, name: string) => {
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { name, v1: 0n, v2: 0n, open: 0 }));
    return r;
  };
  for (const [staffId, balance] of v1AdvanceBalances(docs, on)) row(keyOfStaff(staffId), balance.name).v1 += balance.centavos;

  const staffOfPath = new Map(docs.map((d) => [d.path, typeof d.data['staffId'] === 'string' ? d.data['staffId'] : '']));
  const links = await v1ReplayRepo.listLinks(tx, orgId, { kinds: [advanceKind.kind, advanceRepaymentKind.kind], storeIds: [store.storeId], to: on });
  for (const l of links) {
    const staffId = staffOfPath.get(l.v1Path);
    if (l.state === 'refused' && staffId && !isExpectedRefusal(l.reason)) row(keyOfStaff(staffId), staffId).open += 1;
  }
  for (const b of await v1ReplayRepo.staffBalancesAtStore(tx, orgId, store.storeId, on)) row(b.personId, b.name).v2 += toCentavos(money(b.balance));

  const differ = [...rows.values()]
    .filter((r) => r.v1 !== r.v2)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((r) => ({ name: r.name, v1: signed(r.v1), v2: signed(r.v2), difference: signed(r.v2 - r.v1), open: r.open }));
  return { agree: rows.size - differ.length, differ };
}

/**
 * T-777 S6 - who asked for a cash request. v1 names the asker by login uid (`requesterUid`), v2 needs a person: the replay reads the `person` master link whose `v1Id`
 * is that uid. docs/tasks/777-wo-27-replay-cash-requests.md slice 2. A link is written only by a person naming it; nothing is ever guessed from a name.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, masterLinksRepo, personsRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { accountLinkFor } from './sales-day';
import { dateTypeProblem } from './supplier-invoice';
import type { ReplayStore, V1Doc, V1Lister } from './types';

export const CASH_REQUEST_DATE_FIELD = 'dayKey';
export const CASH_REQUEST_COLLECTION = 'cashRequests';

export async function listCashRequestDocs(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<V1Doc[]> {
  const path = `stores/${store.v1StoreId}/${CASH_REQUEST_COLLECTION}`;
  const problem = await dateTypeProblem(lister, path, CASH_REQUEST_DATE_FIELD, 'cash request', 'cash requests');
  if (problem) throw refuse(`replay: ${CASH_REQUEST_DATE_FIELD} is not stored as text (${CASH_REQUEST_COLLECTION})`, problem);
  if (!lister.listByField) throw refuse('replay: the v1 reader cannot list by field', 'The old ERP reader cannot list by date, which cash requests need.');
  return lister.listByField(path, CASH_REQUEST_DATE_FIELD, from, to);
}

export interface Requester {
  /** The v1 login uid ('' when the request names none). */
  readonly uid: string;
  readonly name: string;
  readonly requests: number;
  readonly linkedTo: { readonly personId: string; readonly name: string } | null;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Each asker of the store's cash requests once, with who they are linked to. Read only. */
export async function listRequesters(tx: Tx, orgId: string, store: ReplayStore, from: string, to: string, lister: V1Lister): Promise<Requester[]> {
  const seen = new Map<string, { name: string; requests: number }>();
  for (const d of await listCashRequestDocs(lister, store, from, to)) {
    const uid = text(d.data['requesterUid']);
    const found = seen.get(uid) ?? { name: '', requests: 0 };
    seen.set(uid, { name: found.name || text(d.data['requesterName']), requests: found.requests + 1 });
  }
  const links = await masterLinksRepo.linksFor(tx, orgId, 'person');
  const out: Requester[] = [];
  for (const [uid, asker] of seen) {
    // The replay's own rule: this store's link or an org-wide one, never another store's.
    const link = uid ? accountLinkFor(links, uid, store.v1StoreId) : undefined;
    const person = link ? await personsRepo.getPersonById(tx, orgId, link.v2Id) : undefined;
    out.push({ uid, ...asker, linkedTo: link ? { personId: link.v2Id, name: person?.displayName ?? link.v2Id } : null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid));
}

/** Links ONE v1 login uid to a person. Never changes a link that exists. */
export async function linkRequester(tx: Tx, actor: Actor, input: { readonly uid: string; readonly personId: string }): Promise<void> {
  await authorize(tx, actor, 'run_legacy_replay');
  const uid = input.uid.trim();
  if (!uid) throw refuse('linkRequester: no uid', 'Name the old login to link.');
  const existing = (await masterLinksRepo.linksFor(tx, actor.orgId, 'person')).find((l) => l.v1Id === uid && l.v1StoreId === '');
  if (existing) throw refuse(`linkRequester: ${uid} is already linked`, `That old login is already linked to person ${existing.v2Id}, and a link is never changed.`);
  if (!(await personsRepo.getPersonById(tx, actor.orgId, input.personId))) throw refuse('linkRequester: unknown person', 'That person does not exist.');
  await masterLinksRepo.insertLink(tx, { orgId: actor.orgId, entity: 'person', v1StoreId: '', v1Id: uid, v2Id: input.personId, v1Unit: null, factorToBase: null, createdBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'replay.requester_linked',
    storeId: null,
    entityId: input.personId,
    before: null,
    after: { v1Uid: uid, personId: input.personId },
    source: 'manual',
  });
}

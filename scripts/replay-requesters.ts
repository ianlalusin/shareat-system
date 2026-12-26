/**
 * `tsx scripts/replay-requesters.ts --org=<id> --store=<id> --from=YYYY-MM-DD --to=YYYY-MM-DD` - T-777 S6: who asked for the old ERP's cash requests, and whom each is linked to.
 * `tsx scripts/replay-requesters.ts --org=<id> --as=<person id> --link=<uid>:<person id>` - writes that one link (gated on `run_legacy_replay`, audited, never overwrites).
 *
 * The askers must be linked before the January replay of cash requests. Reads v1 only with `.get()`.
 */
import { config } from 'dotenv';
import { closeDb, posV1Repo, withOrgPrincipal } from '@shareat/db';
import { parseBusinessDate } from '@shareat/core/datetime';
import { linkRequester, listRequesters, liveV1ErpDocLister } from '@shareat/domain';
import { scriptArg } from './lib/args';

config({ path: '.env.local' });

async function main(): Promise<number> {
  const orgId = scriptArg('org');
  const link = scriptArg('link');
  if (!orgId) {
    console.error('replay-requesters: --org=<id> is required.');
    return 2;
  }
  if (link !== undefined) {
    const operatorId = scriptArg('as');
    const cut = link.indexOf(':');
    if (!operatorId || cut < 1 || cut === link.length - 1) {
      console.error('replay-requesters: --link=<uid>:<person id> needs --as=<person id>.');
      return 2;
    }
    const uid = link.slice(0, cut);
    const personId = link.slice(cut + 1);
    await withOrgPrincipal(orgId, (tx) => linkRequester(tx, { orgId, personId: operatorId }, { uid, personId }));
    console.log(`replay-requesters: linked ${uid} to person ${personId}`);
    return 0;
  }
  const storeId = scriptArg('store');
  const from = scriptArg('from');
  const to = scriptArg('to');
  if (!storeId || !from || !to) {
    console.error('replay-requesters: --store=<id>, --from=YYYY-MM-DD and --to=YYYY-MM-DD are required to list the askers.');
    return 2;
  }
  parseBusinessDate(from);
  parseBusinessDate(to);
  const lister = liveV1ErpDocLister();
  if (!lister) {
    console.error('replay-requesters: V1_ERP_FIRESTORE_KEY_PATH is not set, so the old ERP cannot be read.');
    return 2;
  }
  const askers = await withOrgPrincipal(orgId, async (tx) => {
    const store = (await posV1Repo.listLiveLinks(tx, orgId)).find((l) => l.storeId === storeId);
    if (!store?.v1ErpStoreId) return null;
    return listRequesters(tx, orgId, { storeId, name: store.storeName, v1StoreId: store.v1ErpStoreId }, from, to, lister);
  });
  if (!askers) {
    console.error('replay-requesters: that store has no v1 ERP store id saved.');
    return 2;
  }
  console.log(`replay-requesters: ${askers.length} askers from ${from} to ${to}`);
  for (const a of askers) {
    console.log(`  ${a.name || '(no name)'} [${a.uid || 'no login'}]: ${a.requests} requests, ${a.linkedTo ? `linked to ${a.linkedTo.name}` : 'not linked'}`);
  }
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error('replay-requesters failed:', err instanceof Error ? err.message : String(err));
    await closeDb();
    process.exit(2);
  });

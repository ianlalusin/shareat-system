/**
 * `tsx scripts/replay-advance-balances.ts --org=<id> --store=<id> --on=YYYY-MM-DD` - T-777 S7: what each person owes on salary advances, v1 against v2, at one store.
 *
 * READ ONLY on both sides (`V1_ERP_FIRESTORE_KEY_PATH`, `.get()` only). Prints to the console and writes no file. Exit code 1 when anybody differs.
 */
import { config } from 'dotenv';
import { closeDb, posV1Repo, withOrgPrincipal } from '@shareat/db';
import { parseBusinessDate } from '@shareat/core/datetime';
import { compareAdvanceBalances, liveV1ErpDocLister } from '@shareat/domain';
import { scriptArg } from './lib/args';

config({ path: '.env.local' });

async function main(): Promise<number> {
  const orgId = scriptArg('org');
  const storeId = scriptArg('store');
  const on = scriptArg('on');
  if (!orgId || !storeId || !on) {
    console.error('replay-advance-balances: --org=<id>, --store=<id> and --on=YYYY-MM-DD are all required.');
    return 2;
  }
  parseBusinessDate(on);
  const lister = liveV1ErpDocLister();
  if (!lister) {
    console.error('replay-advance-balances: V1_ERP_FIRESTORE_KEY_PATH is not set, so the old ERP cannot be read.');
    return 2;
  }
  const report = await withOrgPrincipal(orgId, async (tx) => {
    const link = (await posV1Repo.listLiveLinks(tx, orgId)).find((l) => l.storeId === storeId);
    if (!link?.v1ErpStoreId) return null;
    return compareAdvanceBalances(tx, orgId, { storeId, name: link.storeName, v1StoreId: link.v1ErpStoreId }, on, lister);
  });
  if (!report) {
    console.error('replay-advance-balances: that store has no v1 ERP store id saved.');
    return 2;
  }
  console.log(`replay-advance-balances: on ${on}, ${report.agree} agree, ${report.differ.length} differ`);
  for (const d of report.differ) console.log(`  ${d.name}: v1 ${d.v1}, v2 ${d.v2}, difference ${d.difference}, refused or waiting ${d.open}`);
  return report.differ.length === 0 ? 0 : 1;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error('replay-advance-balances failed:', err instanceof Error ? err.message : String(err));
    await closeDb();
    process.exit(2);
  });

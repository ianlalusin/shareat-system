/**
 * `tsx scripts/replay-field-check.ts --org=<id> --store=<v2 store id> --from=YYYY-MM-DD --to=YYYY-MM-DD` - T-777 WO-28: does the replay know every field of v1's records?
 * Read-only on both sides. Prints counts and names only. Exit 1 when any kind has an unknown field or its list is refused. Run it for the whole month before a replay.
 */
import { config } from 'dotenv';
import { closeDb } from '@shareat/db';
import { parseBusinessDate } from '@shareat/core/datetime';
import { liveV1ErpDocLister } from '@shareat/domain';
import { scriptArg } from './lib/args';
import { failed, reportLines, runFieldCheck } from './lib/replay-field-check';

config({ path: '.env.local' });

async function main(): Promise<number> {
  const orgId = scriptArg('org');
  const storeId = scriptArg('store');
  const from = scriptArg('from');
  const to = scriptArg('to');
  if (!orgId || !storeId || !from || !to) {
    console.error('replay-field-check: --org=<id>, --store=<id>, --from=YYYY-MM-DD and --to=YYYY-MM-DD are required.');
    return 2;
  }
  parseBusinessDate(from);
  parseBusinessDate(to);
  const lister = liveV1ErpDocLister();
  if (!lister) {
    console.error('replay-field-check: V1_ERP_FIRESTORE_KEY_PATH is not set, so the old ERP cannot be read.');
    return 2;
  }
  const results = await runFieldCheck(orgId, storeId, lister, from, to);
  if (!results) {
    console.error('replay-field-check: that store has no v1 ERP store id saved.');
    return 2;
  }
  for (const line of reportLines(results)) console.log(line);
  return failed(results) ? 1 : 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    // The name only: a message from the database driver can carry an address.
    console.error('replay-field-check failed:', err instanceof Error ? err.name : 'error');
    await closeDb();
    process.exit(2);
  });

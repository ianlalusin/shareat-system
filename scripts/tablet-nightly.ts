/**
 * `npm run tablet-nightly` - T-766 S2: the 05:45 Manila tablet clean-up, over every org. The units are docs/ops/shareat-tablet-nightly.{service,timer}.
 *
 * Per org: a linked tablet that is dead (removed, or unused for 30 days) has its live clock terminal revoked and its Firebase user disabled (audited as the system). Then, once for all orgs, tablet link requests
 * older than 7 days are deleted (under the SYSTEM role: the app role has no DELETE grant on that table, and that is right).
 *
 * Exit code is load-bearing: non-zero when any org failed or the delete failed. Counts only are printed, never a name, a uid or a token. Re-running changes nothing.
 * ⛔ Registering this job is not the finish line. Arming its timer is, and only Ian can do that.
 */
import { config } from 'dotenv';
import { closeDb } from '@shareat/db';
import { runTabletNightlyJob, storageFaultReason } from '@shareat/domain';
import { createFirestoreTerminalDriver } from '@shareat/sync-firestore';

config({ path: '.env.local' });

async function main(): Promise<number> {
  const trigger = process.argv.includes('--manual') ? 'manual' : 'cron';
  console.log(`tablet-nightly: running (${trigger})`);

  const result = await runTabletNightlyJob({ driver: createFirestoreTerminalDriver() });

  for (const o of result.outcomes) {
    if (!o.ok) console.error(`  org ${o.orgId}: FAILED - ${o.error ?? 'unknown'}`);
    else console.log(`  org ${o.orgId}: revoked ${o.revoked ?? 0} clock terminal(s) of dead tablets`);
  }
  console.log(`  link requests deleted: ${result.requestsDeleted === null ? 'FAILED' : result.requestsDeleted}`);

  if (result.hadFailures) {
    console.error('tablet-nightly: finished WITH FAILURES - see above.');
    return 1;
  }
  console.log(`tablet-nightly: ok - ${result.outcomes.length} org(s)`);
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    // Only the error class: a database message can echo a row value.
    console.error('tablet-nightly: crashed -', err instanceof Error ? err.name : 'unknown error', '- storage:', storageFaultReason(err));
    await closeDb();
    process.exit(1);
  });

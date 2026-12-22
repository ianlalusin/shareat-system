/**
 * `npm run count-expiry-sweep` - the physical-count expiry sweep, every 5 minutes, over every org. The units are docs/ops/shareat-count-expiry-sweep.{service,timer}.
 *
 * Cancels every count that is past its time limit and still open/counting/reviewing (the rooms are then free; nothing is posted) and writes one audit row per count.
 * Exit code is load-bearing: non-zero when any org failed. Counts only are printed. Re-running changes nothing.
 * ⛔ Registering this job is not the finish line. Arming its timer is, and only Ian can do that.
 */
import { config } from 'dotenv';
import { closeDb } from '@shareat/db';
import { runCountExpirySweepJob, storageFaultReason } from '@shareat/domain';

config({ path: '.env.local' });

async function main(): Promise<number> {
  const trigger = process.argv.includes('--manual') ? 'manual' : 'cron';
  console.log(`count-expiry-sweep: running (${trigger})`);

  const result = await runCountExpirySweepJob();

  for (const o of result.outcomes) {
    if (!o.ok) console.error(`  org ${o.orgId}: FAILED - ${o.error ?? 'unknown'}`);
    else if ((o.cancelled ?? 0) > 0) console.log(`  org ${o.orgId}: cancelled ${o.cancelled} expired count(s)`);
  }

  if (result.hadFailures) {
    console.error('count-expiry-sweep: finished WITH FAILURES - see above.');
    return 1;
  }
  console.log(`count-expiry-sweep: ok - ${result.outcomes.length} org(s)`);
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    // Only the error class: a database message can echo a row value.
    console.error('count-expiry-sweep: crashed -', err instanceof Error ? err.name : 'unknown error', '- storage:', storageFaultReason(err));
    await closeDb();
    process.exit(1);
  });

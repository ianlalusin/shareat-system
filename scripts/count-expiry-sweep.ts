/**
 * `npm run count-expiry-sweep` - the five-minute sweeps, over every org. The units are docs/ops/shareat-count-expiry-sweep.{service,timer}.
 *
 * 1. Cancels every count that is past its time limit and still open/counting/reviewing (the rooms are then free; nothing is posted), one audit row per count.
 * 2. T-778 WO-4: expires unpaid online wallet orders, one order event each.
 * 3. T-778 WO-33: blanks the contact details of online orders untouched past `online.retention_days` (cannot be undone), one audit row per org.
 * Each runs even when another fails. Exit code is load-bearing: non-zero when any org failed in any. Counts only are printed. Re-running changes nothing.
 * ⛔ Registering this job is not the finish line. Arming its timer is, and only Ian can do that.
 */
import { config } from 'dotenv';
import { closeDb } from '@shareat/db';
import { runCountExpirySweepJob, runSiteOrderContactClearJob, runSiteOrderExpiryJob, storageFaultReason } from '@shareat/domain';

config({ path: '.env.local' });

interface Outcome {
  readonly orgId: string;
  readonly ok: boolean;
  readonly error?: string;
}

async function sweep<T extends Outcome>(
  name: string,
  job: () => Promise<{ outcomes: T[]; hadFailures: boolean }>,
  line: (o: T) => string | null,
): Promise<boolean> {
  try {
    const result = await job();
    for (const o of result.outcomes) {
      if (!o.ok) console.error(`  org ${o.orgId}: FAILED - ${o.error ?? 'unknown'}`);
      else {
        const done = line(o);
        if (done) console.log(`  org ${o.orgId}: ${done}`);
      }
    }
    if (result.hadFailures) console.error(`${name}: finished WITH FAILURES - see above.`);
    else console.log(`${name}: ok - ${result.outcomes.length} org(s)`);
    return !result.hadFailures;
  } catch (err) {
    // Only the error class: a database message can echo a row value.
    console.error(`${name}: crashed -`, err instanceof Error ? err.name : 'unknown error', '- storage:', storageFaultReason(err));
    return false;
  }
}

async function main(): Promise<number> {
  const trigger = process.argv.includes('--manual') ? 'manual' : 'cron';
  console.log(`count-expiry-sweep: running (${trigger})`);

  const counts = await sweep('count-expiry-sweep', () => runCountExpirySweepJob(), (o) => (o.cancelled ? `cancelled ${o.cancelled} expired count(s)` : null));
  const orders = await sweep('site-order-expiry', () => runSiteOrderExpiryJob(), (o) => (o.expired ? `expired ${o.expired} unpaid online order(s)` : null));
  const contacts = await sweep('site-order-contacts', () => runSiteOrderContactClearJob(), (o) => (o.cleared ? `blanked contact details on ${o.cleared} old online order(s)` : null));
  return counts && orders && contacts ? 0 : 1;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(() => process.exit(1));

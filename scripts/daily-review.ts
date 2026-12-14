/**
 * `npm run daily-review` - T-717 S1: the nightly daily review. For every organisation: yesterday's records (Manila business day) are put through the five `daily_*` rules and the
 * hits are stored in `daily_reviews`, one row per organisation and day. A re-run REPLACES that day's row. It reads the books and writes only that digest: nothing is posted,
 * changed, approved or voided. S1 has no AI call and no email.
 *
 * Invoked by the host's systemd timer, daily:
 *
 *   docs/ops/shareat-daily-review.timer  (OnCalendar=*-*-* 06:45:00 Asia/Manila, after the 06:00 POS day import)
 *
 * Exit code is load-bearing: non-zero when any organisation failed, or when no organisation was found at all.
 *
 * Flags: `--org=<id>` runs one organisation; `--day=YYYY-MM-DD` reviews that day instead of yesterday; `--manual` records trigger `manual` (a human typed it).
 */
import { config } from 'dotenv';
import { closeDb } from '@shareat/db';
import { runDailyReview } from '@shareat/domain';
import { scriptArg } from './lib/args';

config({ path: '.env.local' });

async function main(): Promise<number> {
  const orgId = scriptArg('org');
  const day = scriptArg('day');
  const trigger = process.argv.includes('--manual') ? 'manual' : 'cron';

  console.log(`daily-review: running (${trigger})${orgId ? ` for org ${orgId}` : ''}`);

  const result = await runDailyReview({ orgId, trigger, ...(day ? { day } : {}) });

  for (const o of result.outcomes) {
    const head = `  ${o.orgName}`;
    if (o.error) {
      console.error(`${head}: FAILED OUTRIGHT - ${o.error}`);
      console.log(`${head}: ${o.detail ?? `reviewed ${o.posted} line(s)`}`);
      continue;
    }
    console.log(`${head}: ${o.detail ?? `reviewed ${o.posted} line(s)`}`);
  }

  if (result.hadFailures) {
    console.error('daily-review: finished WITH FAILURES - see above.');
    return 1;
  }
  if (result.outcomes.length === 0) {
    console.error('daily-review: no orgs were processed - nothing to review?');
    return 1;
  }
  const lines = result.outcomes.reduce((sum, o) => sum + o.posted, 0);
  console.log(`daily-review: ok - ${lines} line(s) to look at - ${result.outcomes.length} orgs`);
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error('daily-review: crashed -', err);
    await closeDb();
    process.exit(1);
  });

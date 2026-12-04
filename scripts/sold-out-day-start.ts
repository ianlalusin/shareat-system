/**
 * `npm run sold-out-day-start` - T-673 S2 (Ian, 3 Dec 2026: "the inventory must link so it automatically becomes unavailable when no inventory").
 *
 * Invoked by the host's systemd timer HOURLY (docs/ops/README.md): once a store's own business day has started (`pos.business_day_start_hour`, whatever it is set to), every live store whose
 * sales lower stock themselves has the à-la-carte sizes whose stock is already at zero marked sold out for the new day (`menu_sold_out`, reason `auto_stock`, set by the system). A store is
 * swept once per business date; later runs that hour or day skip it. Idempotent: a size already out, or put back by a person today, is left alone.
 *
 * Exit code is load-bearing: non-zero when an org failed outright or a store could not be evaluated, or when no org was found at all.
 * Flags: `--org=<id>` runs one org; `--manual` records the run trigger `manual` instead of `cron`.
 *
 * Registering this job is not the finish line. Arming its timer is, and only Ian can do that (docs/ops/README.md).
 */
import { config } from 'dotenv';
import { closeDb } from '@shareat/db';
import { soldOutDayStartSweep } from '@shareat/domain';
import { scriptArg } from './lib/args';

config({ path: '.env.local' });

async function main(): Promise<number> {
  const orgId = scriptArg('org');
  const trigger = process.argv.includes('--manual') ? 'manual' : 'cron';
  console.log(`sold-out-day-start: running (${trigger})${orgId ? ` for org ${orgId}` : ''}`);

  const result = await soldOutDayStartSweep({ orgId, trigger, now: new Date() });

  for (const o of result.outcomes) {
    if (o.error) console.error(`  ${o.orgName}: FAILED OUTRIGHT - ${o.error}`);
    else console.log(`  ${o.orgName}: checked ${o.stores} stores - marked ${o.marked} sold out, ${o.skipped} already swept today`);
  }
  if (result.hadFailures) {
    console.error('sold-out-day-start: finished WITH FAILURES - see above.');
    return 1;
  }
  if (result.outcomes.length === 0) {
    console.error('sold-out-day-start: no orgs were processed - nothing to check?');
    return 1;
  }
  console.log(`sold-out-day-start: ok - ${result.outcomes.length} orgs`);
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error('sold-out-day-start: crashed -', err);
    await closeDb();
    process.exit(1);
  });

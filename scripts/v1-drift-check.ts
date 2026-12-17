/**
 * `npm run v1-drift-check` - T-735 S1: the nightly "what changed in v1" check of replayed days. For every organisation it lists v1 (read-only, the replay's own lister) for each store the replay has
 * copied and compares it with the replay's links: records ADDED in v1 since, EDITED since they were copied, DELETED after they were copied. It writes findings (`v1_drift`) and nothing else:
 * nothing is landed, voided or posted. Findings show on the Replay page.
 *
 * Invoked by the host's systemd timer, daily:
 *
 *   docs/ops/shareat-v1-drift-check.timer  (OnCalendar=*-*-* 02:30:00 Asia/Manila)
 *
 * OFF until the business rule `replay.drift_check_enabled` is On (Settings > Business rules > Replay v1): with it Off the run reads nothing from v1 and says so.
 * Exit code is load-bearing: non-zero when any organisation failed, a store could not be read, or no organisation was found at all.
 *
 * Flags: `--org=<id>` runs one organisation; `--manual` records trigger `manual` (a human typed it; the switch does not gate it, so it can measure the read cost before the switch is turned On).
 */
import { config } from 'dotenv';
import { closeDb } from '@shareat/db';
import { v1DriftSweep } from '@shareat/domain';
import { scriptArg } from './lib/args';

config({ path: '.env.local' });

async function main(): Promise<number> {
  const orgId = scriptArg('org');
  const trigger = process.argv.includes('--manual') ? 'manual' : 'cron';
  console.log(`v1-drift-check: running (${trigger})${orgId ? ` for org ${orgId}` : ''}`);

  const result = await v1DriftSweep({ orgId, trigger, now: new Date() });

  for (const o of result.outcomes) {
    const head = `  ${o.orgName}`;
    if (o.error) {
      console.error(`${head}: FAILED OUTRIGHT - ${o.error}`);
      continue;
    }
    console.log(`${head}: ${o.detail ?? `findings ${o.posted}`}`);
    for (const f of o.failures) {
      if (f.kind === 'notice') console.log(`${head}:   note - ${f.reason}`);
      else console.error(`${head}:   FAILED - ${f.subjectName}: ${f.reason}`);
    }
  }

  if (result.hadFailures) {
    console.error('v1-drift-check: finished WITH FAILURES - see above.');
    return 1;
  }
  if (result.outcomes.length === 0) {
    console.error('v1-drift-check: no orgs were processed - nothing to check?');
    return 1;
  }
  const found = result.outcomes.reduce((n, o) => n + o.posted, 0);
  console.log(`v1-drift-check: ok - ${found} finding(s) recorded - ${result.outcomes.length} orgs`);
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error('v1-drift-check: crashed -', err);
    await closeDb();
    process.exit(1);
  });

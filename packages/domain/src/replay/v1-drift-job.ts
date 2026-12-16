/**
 * `v1DriftSweep` - the 02:30 Manila "what changed in v1" check. T-735 S1, `docs/tasks/735-v1-nightly-drift-check.md` ruling 4.
 *
 * For every organisation it lists v1 for each store the replay has copied (read-only, the replay's own lister) and compares it with `v1_replay_links` (`compareDrift`). It writes only `v1_drift`
 * findings and the `changed in v1` flag: it **lands, voids and posts nothing**. Landing an added record, fixing an edited one or deciding about a deleted one stays a person's step on /replay.
 *
 * ## The rules that are easy to break
 *  - Off by default: the nightly timer does nothing - and makes NO v1 read - until `replay.drift_check_enabled` is On. A person's "Check now" (`trigger: 'manual'`) is not gated by the switch.
 *  - Every read and write runs under `withOrgPrincipal`, never a bare transaction (RLS fails closed without `app.org_id`).
 *  - A kind or store whose listing fails is a failure line, never "everything was deleted".
 *  - The lister is injected (`options.lister`); production passes nothing and gets the live read-only one.
 *  - Same run/lock/`scheduler_runs` record as the POS day import: `runJobForOrg`.
 */
import { toBusinessDate } from '@shareat/core';
import { withOrgPrincipal, type SchedulerFailure } from '@shareat/db';
import { runJobForOrg, listOrgsToRun, type JobOutcome } from '../scheduler';
import { liveV1ErpDocLister } from '../pos/v1-erp-feed';
import { liveLoyaltyReader } from './loyalty-live';
import { compareDrift, readDriftRules } from './drift';
import type { ReplayContext, ReplayKind, V1Lister } from './types';

export interface V1DriftSweepResult {
  readonly outcomes: JobOutcome[];
  readonly hadFailures: boolean;
}

export async function v1DriftSweep(options: {
  orgId?: string;
  now: Date;
  trigger?: 'cron' | 'manual';
  /** Injected in every test; absent = the live read-only v1 lister. */
  lister?: V1Lister | null;
  kinds?: Readonly<Record<string, ReplayKind>>;
  /** The replay context the org-wide (loyalty) pass reads through. Injected in every test; absent = the live reader when `V1_POS_FIRESTORE_KEY_PATH` is set, else none (the pass says so). */
  ctx?: ReplayContext;
}): Promise<V1DriftSweepResult> {
  const { now } = options;
  const trigger = options.trigger ?? 'cron';
  const today = toBusinessDate(now);
  // `scheduler_runs.period` is a `YYYY-MM` shape: a daily job records the Manila month it ran in.
  const period = today.slice(0, 7);
  const orgs = await listOrgsToRun(options.orgId);
  const outcomes: JobOutcome[] = [];

  for (const org of orgs) {
    outcomes.push(
      await runJobForOrg(
        org,
        'replay_drift_check',
        period,
        trigger,
        async () => {
          const { enabled, windowDays } = await withOrgPrincipal(org.id, (tx) => readDriftRules(tx, org.id, today));
          if (trigger === 'cron' && !enabled) return { posted: 0, skipped: 0, failures: [], detail: 'switch off - no v1 reads' };
          const lister = options.lister === undefined ? liveV1ErpDocLister() : options.lister;
          if (!lister) {
            const f: SchedulerFailure = { subjectId: org.id, subjectName: 'v1 connection', reason: 'The old ERP is not connected on this server (V1_ERP_FIRESTORE_KEY_PATH is not set), so nothing was compared.' };
            return { posted: 0, skipped: 0, failures: [f], detail: 'v1 not connected' };
          }
          const loyalty = options.ctx ? null : liveLoyaltyReader();
          const ctx: ReplayContext | undefined = options.ctx ?? (loyalty ? { loyaltyReader: loyalty.reader } : undefined);
          const r = await compareDrift(org.id, { today }, { lister, ...(options.kinds ? { kinds: options.kinds } : {}), ...(ctx ? { ctx } : {}) }, windowDays);
          const failures: SchedulerFailure[] = r.errors.map((e) => ({ subjectId: e.storeId ?? org.id, subjectName: `${e.storeName} ${e.kind}`, reason: e.message }));
          for (const n of r.notes) failures.push({ subjectId: org.id, subjectName: 'note', reason: n, kind: 'notice' });
          return {
            posted: r.added + r.edited + r.deleted,
            skipped: r.cleared,
            failures,
            detail: `stores ${r.stores} - v1 docs read ${r.reads} - added ${r.added} - edited ${r.edited} - deleted ${r.deleted} - cleared ${r.cleared} - failed ${r.errors.length}`,
          };
        },
        now,
      ),
    );
  }
  return { outcomes, hadFailures: outcomes.some((o) => o.failed > 0 || o.error) };
}

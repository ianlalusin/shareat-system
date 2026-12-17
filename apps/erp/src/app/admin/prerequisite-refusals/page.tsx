import { formatBusinessDateTime } from '@shareat/core/datetime';
import { requirePageAccess } from '../../../lib/page-access';
import { refusalCounts } from './lib';
import { Page } from '@/components/shell/Page';

export const metadata = { title: 'Prerequisite walls — Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * T-245 — the number that decides which of 58 features get a tutorial first.
 * docs/tasks/245-prerequisite-refusal-counter.md §4.
 *
 * Read-only, no workflow: unlike `/findings`, a refusal is not a defect to clear — it is a fact
 * about how a feature gets used, and this page exists to be looked at, not acted on. Slice 1 wires
 * exactly two `reasonCode`s (both in `attendance/credentials.ts`); the rest of the 130 sites are
 * slice 2.
 */
export default async function PrerequisiteRefusalsPage() {
  const { actor, refusal } = await requirePageAccess('/admin/prerequisite-refusals');
  if (refusal) return refusal;
  const rows = await refusalCounts(actor.orgId);

  return (
    <Page
      density="table"
      title="Prerequisite walls"
      description={
        'How often people were stopped because another step had to be done first, counted by reason. ' +
        'After a month, the counts show which features need a tutorial first.'
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Nobody has been stopped this way yet.
        </p>
      ) : (
        <div className="relative overflow-x-auto">
          <table aria-label="Prerequisite walls" className="w-full min-w-[560px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-neutral-300 text-left dark:border-neutral-700">
                <th className="py-2 pr-4 font-medium">Reason code</th>
                <th className="py-2 pr-4 font-medium">Domain</th>
                <th className="py-2 pr-4 font-medium">Count</th>
                <th className="py-2 pr-4 font-medium">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.reasonCode} className="border-b border-neutral-100 dark:border-neutral-900">
                  <td className="py-2 pr-4 font-mono text-xs">{r.reasonCode}</td>
                  <td className="py-2 pr-4">{r.domain}</td>
                  <td className="py-2 pr-4">{r.count}</td>
                  <td className="py-2 pr-4">{formatBusinessDateTime(r.lastOccurredAt, { dateStyle: 'long' })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

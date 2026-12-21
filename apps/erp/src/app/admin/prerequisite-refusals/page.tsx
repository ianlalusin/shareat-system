import { EmptyNote, Table, Th, Td } from '@/components/ui';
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
        <EmptyNote>Nobody has been stopped this way yet.</EmptyNote>
      ) : (
        <Table label="Prerequisite walls" className="min-w-[560px]">
          <thead>
            <tr>
              <Th>Reason code</Th>
              <Th>Domain</Th>
              <Th>Count</Th>
              <Th>Last seen</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.reasonCode}>
                <Td className="font-mono text-xs">{r.reasonCode}</Td>
                <Td>{r.domain}</Td>
                <Td>{r.count}</Td>
                <Td>{formatBusinessDateTime(r.lastOccurredAt, { dateStyle: 'long' })}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Page>
  );
}

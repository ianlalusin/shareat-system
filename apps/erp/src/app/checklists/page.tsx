import Link from 'next/link';
import { formatBusinessDateTime, formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { FilterRow } from '@/components/FilterRow';
import { NAV_LINK } from '@/components/action-link';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, EmptyNote, Input, LinkRow, RowLink, Table, Td, Th } from '@/components/ui';
import { storePageScope } from '../../lib/store-scope';
import { withOrgPrincipal } from '../expenses/lib';
import { loadDay, readDate } from './lib';
import { buildDayRows, SHIFT_LABEL } from './view';

export const metadata = { title: 'Checklists — Shareat System' };
export const dynamic = 'force-dynamic';

export default async function ChecklistsPage({ searchParams }: { searchParams: Promise<{ store?: string; date?: string }> }) {
  const sp = await searchParams;
  const scope = await storePageScope('/checklists', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;
  const date = readDate(sp.date);

  const day = await withOrgPrincipal(actor.orgId, (tx) => loadDay(tx, actor, storeId, date));
  const rows = buildDayRows({
    due: day.result.due.map((d) => d.template.id),
    reports: day.reports,
    templates: day.templates,
    positions: day.positions,
    people: day.people,
  });
  const settings = `/settings/checklists?store=${storeId}`;

  return (
    <Page density="table">
      <PageHeader
        title="Checklists"
        description={formatBusinessDayLong(date)}
        actions={day.canManage && day.hasList ? <Link href={settings} className={NAV_LINK}>Edit lists</Link> : undefined}
      />
      <FilterRow ariaLabel="Choose the day">
        <input type="hidden" name="store" value={storeId} />
        <label className="text-sm">
          Day
          <Input type="date" name="date" defaultValue={date} max={toBusinessDate()} className="mt-2 block" />
        </label>
      </FilterRow>

      {!day.hasList && rows.length === 0 ? (
        <div className="space-y-2">
          <EmptyNote>This store has no checklist yet.</EmptyNote>
          {day.canManage ? <Link href={settings} className={NAV_LINK}>Add checklist</Link> : null}
        </div>
      ) : rows.length === 0 ? (
        <EmptyNote>No checklist is due for you on this day.</EmptyNote>
      ) : (
        <Table label="Checklists">
          <thead>
            <tr>
              <Th>Checklist</Th>
              <Th>State</Th>
              <Th>Shift</Th>
              <Th>Position</Th>
              <Th>Sent by</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <LinkRow key={r.templateId}>
                <Td>
                  <RowLink href={`/checklists/${r.templateId}?store=${storeId}&date=${date}`}>{r.name}</RowLink>
                </Td>
                <Td><Badge tone={r.state.tone} label={r.state.label} /></Td>
                <Td>{SHIFT_LABEL[r.shift]}</Td>
                <Td>{r.position}</Td>
                <Td className="text-muted">
                  {r.by && r.at ? `${r.by}, ${formatBusinessDateTime(r.at, { dateStyle: 'medium', timeStyle: 'short' })}` : '—'}
                </Td>
              </LinkRow>
            ))}
          </tbody>
        </Table>
      )}
    </Page>
  );
}

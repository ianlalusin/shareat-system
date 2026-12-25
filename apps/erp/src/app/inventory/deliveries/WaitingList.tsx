/** T-785 S2 — the manager's list: goods still waiting and counts that did not match (a table; stacked rows on a phone). */
import type { WaitingRow } from '@shareat/domain';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { INVENTORY_DELIVERY_VOID_RULES, INVENTORY_WAITING_RULES } from '@shareat/domain/field-rules';
import Link from 'next/link';
import { CheckedForm } from '@/components/forms';
import { ConfirmDestructive, DataTable, RowActions } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { ignoreDifferenceAction, missingAction, supplierOwesAction, wrongEntryAction } from './waiting-actions';

const signed = (v: string) => (v.startsWith('-') || /^0\.?0*$/.test(v) ? v : `+${v}`);

const hidden = (countId: string, storeId: string) => (
  <>
    <input type="hidden" name="countId" value={countId} />
    <input type="hidden" name="storeId" value={storeId} />
  </>
);

function control(choice: WaitingRow['choices'][number], countId: string, storeId: string) {
  switch (choice) {
    case 'supplier_owes':
      return (
        <CheckedForm rules={INVENTORY_WAITING_RULES} action={supplierOwesAction}>
          {hidden(countId, storeId)}
          <ConfirmDestructive tier="confirm" quiet label="Supplier owes" reason={{ rule: INVENTORY_WAITING_RULES.reason }} consequence="Returns the missing goods to the supplier from Receiving." />
        </CheckedForm>
      );
    case 'missing':
      return (
        <form action={missingAction}>
          {hidden(countId, storeId)}
          <ConfirmDestructive tier="confirm" quiet label="Missing" consequence="Writes the missing goods off as a count correction in Receiving." />
        </form>
      );
    case 'add_goods':
      return (
        <Link href={`/inventory/deliveries?store=${storeId}&tab=waiting&extra=${countId}`} className={NAV_LINK}>
          Add goods
        </Link>
      );
    case 'wrong_entry':
      return (
        <CheckedForm rules={INVENTORY_DELIVERY_VOID_RULES} action={wrongEntryAction}>
          {hidden(countId, storeId)}
          <ConfirmDestructive
            tier="admin-pin"
            label="Wrong entry"
            reason={{ rule: INVENTORY_DELIVERY_VOID_RULES.reason }}
            consequence="Moves the goods back and voids the delivery, then you type it again. Refused once any of it was used or sold. An administrator must approve with their own PIN."
          />
        </CheckedForm>
      );
    case 'ignore':
      return (
        <CheckedForm rules={INVENTORY_WAITING_RULES} action={ignoreDifferenceAction}>
          {hidden(countId, storeId)}
          <ConfirmDestructive tier="confirm" quiet label="Ignore" reason={{ rule: INVENTORY_WAITING_RULES.reason }} consequence="Closes this difference without changing any stock." />
        </CheckedForm>
      );
  }
}

/** Two choices show on the row; the rest are behind its ⋯. */
function choicesOf(r: WaitingRow, countId: string, storeId: string) {
  const all = r.choices.map((choice) => ({ key: choice, node: control(choice, countId, storeId) }));
  const none = { key: 'none', node: null };
  return <RowActions controls={[all[0] ?? none, all[1] ?? none]} more={{ name: r.itemName, items: all.slice(2) }} />;
}

export function WaitingList({ rows, storeId }: { rows: readonly WaitingRow[]; storeId: string }) {
  return (
    <DataTable
      label="Waiting"
      rows={rows}
      rowKey={(r) => r.countId ?? r.itemId}
      emptyWords="Nothing is waiting to be put in a room."
      columns={[
        {
          key: 'item',
          header: 'Item',
          cell: (r) => (
            <>
              <span className="font-medium">{r.itemName}</span>
              <span className="ml-2 font-mono text-xs text-muted">{r.itemCode}</span>
            </>
          ),
        },
        { key: 'since', header: 'Since', cell: (r) => (r.since ? formatBusinessDateTime(r.since, { dateStyle: 'medium', timeStyle: 'short' }) : '—') },
        { key: 'by', header: 'Recorded by', cell: (r) => <span className="text-muted">{r.recordedBy || '—'}</span> },
        { key: 'recorded', header: 'Recorded', numeric: true, cell: (r) => <>{r.recorded} {r.unit}</> },
        { key: 'counted', header: 'Counted', numeric: true, cell: (r) =>
            r.counted === null ? (
              '—'
            ) : (
              <>
                {r.counted} {r.unit}
                {r.tries ? <span className="ml-2 text-xs text-muted">{r.tries} tries</span> : null}
              </>
            ) },
        { key: 'difference', header: 'Difference', numeric: true, cell: (r) => (r.difference === null ? '—' : <span className="text-warning-ink">{signed(r.difference)} {r.unit}</span>) },
        { key: 'choices', header: 'Choose', phoneBare: true, cell: (r) => (r.countId ? choicesOf(r, r.countId, storeId) : null) },
      ]}
    />
  );
}

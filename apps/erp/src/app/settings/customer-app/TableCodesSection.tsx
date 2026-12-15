import { ConfirmDestructive, NumTd, Table, Td, Th } from '@/components/ui';
import type { DinerCodeView } from '@shareat/domain';
import { endCodeAction } from './actions';

const time = (d: Date) => d.toLocaleString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });

/** T-727 rule 6: the store's live table codes, with "End code" per row. Ending a code stops it now and signs every joined phone out. */
export function TableCodesSection({ storeId, codes }: { storeId: string; codes: DinerCodeView[] }) {
  return (
    <section data-table-codes className="space-y-2 rounded-lg border border-surface-border p-4">
      <h2 className="font-medium">
        Table codes{' '}
        <span className="ml-1 inline-flex rounded-full bg-canvas px-2 py-0.5 text-xs font-normal text-muted">{codes.length} live</span>
      </h2>
      <p className="text-xs text-muted">A code is made at the table by a cashier or server and lasts until the table closes or its time runs out. End a code if a slip was shared by mistake.</p>
      {codes.length === 0 ? (
        <p className="text-sm text-muted">No live table codes at this store right now.</p>
      ) : (
        <Table label="Live table codes" card={{ title: 'Table', subtitle: 'Code', keys: ['Issued by', 'Issued', 'Ends', 'Phones'] }}>
          <thead>
            <tr>
              <Th>Table</Th>
              <Th>Code</Th>
              <Th>Issued by</Th>
              <Th>Issued</Th>
              <Th>Ends</Th>
              <Th numeric>Phones</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {codes.map((c) => (
              <tr key={c.id} data-table-code>
                <Td className="font-medium">{c.tableLabel}</Td>
                <Td className="font-mono tabular-nums">{c.code}</Td>
                <Td>{c.issuedByName ?? 'Unknown'}</Td>
                <Td className="tabular-nums">{time(c.issuedAt)}</Td>
                <Td className="tabular-nums">{time(c.expiresAt)}</Td>
                <NumTd>{c.phones}</NumTd>
                <Td className="text-right whitespace-nowrap">
                  <form data-card-ignore action={endCodeAction} className="flex items-center justify-end">
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="codeId" value={c.id} />
                    <ConfirmDestructive
                      tier="confirm"
                      quiet
                      label="End code"
                      consequence={`${c.tableLabel}'s code stops working now${c.phones > 0 ? ` and ${c.phones} ${c.phones === 1 ? 'phone is' : 'phones are'} signed out` : ''}. A cashier can make a new one.`}
                    />
                  </form>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  );
}

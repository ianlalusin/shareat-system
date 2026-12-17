import { formatMoney, type Money } from '@shareat/core/money';

export interface SalesPeriodRow {
  period: string | null;
  storeId: string | null;
  storeName?: string;
  total: Money;
}

export interface SalesChannelRow {
  channelId: string | null;
  channelName: string;
  isRemittedDaily: boolean;
  total: Money;
}

export interface SalesModeRow {
  mode: 'unli' | 'ala_carte';
  total: Money;
}

const MODE_LABEL: Record<SalesModeRow['mode'], string> = { unli: 'Unlimited', ala_carte: 'À la carte' };

export function SalesReconciliationIndicator({
  reconciles,
  ledgerTotal,
  channelTotal,
  modeTotal,
}: {
  reconciles: boolean;
  ledgerTotal: Money;
  channelTotal: Money;
  modeTotal: Money;
}) {
  return (
    <div
      role="status"
      className={
        reconciles
          ? 'rounded-lg border-2 border-success bg-success-soft p-4'
          : 'rounded-lg border-4 border-danger bg-danger-surface p-4'
      }
    >
      <p className={reconciles ? 'text-lg font-bold text-success' : 'text-2xl font-extrabold uppercase tracking-wide text-danger'}>
        {reconciles ? 'Reconciles' : 'DOES NOT RECONCILE'}
      </p>
      <p className={reconciles ? 'mt-1 text-sm text-success' : 'mt-1 text-base font-semibold text-danger'}>
        Ledger {formatMoney(ledgerTotal)} {reconciles ? '=' : '≠'} channels {formatMoney(channelTotal)} {reconciles ? '=' : '≠'} modes {formatMoney(modeTotal)}
      </p>
      {!reconciles ? (
        <p className="mt-2 text-sm text-danger">
          The channel and payment-mode breakdown and the ledger total should always agree. Stop
          and ask for help before trusting any other figure on this screen.
        </p>
      ) : null}
    </div>
  );
}

export function SalesPeriodTable({ rows, total }: { rows: SalesPeriodRow[]; total: Money }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
      <table className="w-full min-w-[420px] border-collapse text-sm">
        <thead>
          <tr className="bg-neutral-50 text-left text-xs uppercase tracking-wide text-neutral-500 dark:bg-neutral-900">
            <th className="px-2 py-2 font-medium">Period</th>
            <th className="px-2 py-2 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.period ?? r.storeId}-${i}`} className="border-t border-neutral-200 dark:border-neutral-800">
              <td className="px-2 py-2">{r.storeName ?? r.period ?? '—'}</td>
              <td className="px-2 py-2 text-right tabular-nums">{formatMoney(r.total)}</td>
            </tr>
          ))}
          <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold dark:border-neutral-700 dark:bg-neutral-900">
            <td className="px-2 py-2">Total</td>
            <td className="px-2 py-2 text-right tabular-nums">{formatMoney(total)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function SalesChannelTable({ rows, total }: { rows: SalesChannelRow[]; total: Money }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
      <table className="w-full min-w-[420px] border-collapse text-sm">
        <thead>
          <tr className="bg-neutral-50 text-left text-xs uppercase tracking-wide text-neutral-500 dark:bg-neutral-900">
            <th className="px-2 py-2 font-medium">Channel</th>
            <th className="px-2 py-2 font-medium">Remitted daily</th>
            <th className="px-2 py-2 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.channelId ?? "pos-corrections"} className="border-t border-neutral-200 dark:border-neutral-800">
              <td className="px-2 py-2">{r.channelName}</td>
              <td className="px-2 py-2 text-xs text-neutral-500">{r.isRemittedDaily ? 'Yes' : 'No — receivable'}</td>
              <td className="px-2 py-2 text-right tabular-nums">{formatMoney(r.total)}</td>
            </tr>
          ))}
          <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold dark:border-neutral-700 dark:bg-neutral-900">
            <td className="px-2 py-2" colSpan={2}>Total</td>
            <td className="px-2 py-2 text-right tabular-nums">{formatMoney(total)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function SalesModeTable({ rows, total }: { rows: SalesModeRow[]; total: Money }) {
  return (
    <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
      <table className="w-full min-w-[320px] border-collapse text-sm">
        <thead>
          <tr className="bg-neutral-50 text-left text-xs uppercase tracking-wide text-neutral-500 dark:bg-neutral-900">
            <th className="px-2 py-2 font-medium">Mode</th>
            <th className="px-2 py-2 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.mode} className="border-t border-neutral-200 dark:border-neutral-800">
              <td className="px-2 py-2">{MODE_LABEL[r.mode]}</td>
              <td className="px-2 py-2 text-right tabular-nums">{formatMoney(r.total)}</td>
            </tr>
          ))}
          <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold dark:border-neutral-700 dark:bg-neutral-900">
            <td className="px-2 py-2">Total</td>
            <td className="px-2 py-2 text-right tabular-nums">{formatMoney(total)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

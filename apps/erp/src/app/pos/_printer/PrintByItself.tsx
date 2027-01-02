'use client';
/**
 * T-805 - "Print by itself" on the POS Printer page: the receipt at payment and the table's QR when a table starts, for this tablet's own cash register.
 * A manager flips them; anyone else, and anyone offline (the saved snapshot's values), reads On or Off.
 */
import { useEffect, useState } from 'react';
import { Banner, Switch } from '@/components/ui';
import { usePos } from '../_shell/pos-context';
import { POS_SNAPSHOT_REFRESH_EVENT } from '../_shell/constants';
import { setPrintByItselfAction } from '../printer/actions';
import type { OwnPrinting } from '../printer/lib';

const ROWS = [
  { key: 'autoPrintReceipt', label: 'Receipt at payment' },
  { key: 'autoPrintTableCode', label: 'Table QR when a table starts' },
] as const;
type Key = (typeof ROWS)[number]['key'];

export function PrintByItself({ own }: { own: OwnPrinting | null }) {
  const pos = usePos();
  const online = pos?.online ?? true;
  const cached = pos?.ordersSnapshot?.payment?.store;
  const [saved, setSaved] = useState(own);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setSaved(own), [own]);

  // Offline the server's answer may be a saved page; the tablet's snapshot is what it prints by.
  const values = !online && cached ? { autoPrintReceipt: cached.autoPrintReceipt === true, autoPrintTableCode: cached.autoPrintTableCode !== false } : saved;
  if (!values || !(saved || pos?.paired)) return null;
  const changeable = online && Boolean(saved?.canChange);

  const flip = async (key: Key) => {
    setBusy(true);
    setError(null);
    try {
      const result = await setPrintByItselfAction({ [key]: !values[key] });
      if (!result.ok) return setError(result.error);
      setSaved(result.own);
      document.dispatchEvent(new CustomEvent(POS_SNAPSHOT_REFRESH_EVENT));
    } catch (err) {
      console.error('[pos printer] could not save the setting', err instanceof Error ? err.name : 'unknown');
      setError('Could not save. Check the connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="print-by-itself" className="space-y-2">
      <h2 id="print-by-itself" className="text-base font-semibold">
        Print by itself
      </h2>
      {error ? <Banner full tone="error">{error}</Banner> : null}
      <dl className="space-y-2">
        {ROWS.map((row) => (
          <div key={row.key} className="flex min-h-11 flex-wrap items-center justify-between gap-2">
            <dt className="text-sm">{row.label}</dt>
            <dd className="text-sm font-semibold">
              {changeable ? <Switch on={values[row.key]} label={row.label} busy={busy} onToggle={() => void flip(row.key)} /> : values[row.key] ? 'On' : 'Off'}
            </dd>
          </div>
        ))}
      </dl>
      {changeable ? null : <p className="text-sm text-muted">{online ? 'A manager can change this.' : 'Connect to change this.'}</p>}
    </section>
  );
}

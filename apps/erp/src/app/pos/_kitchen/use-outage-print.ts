'use client';

/**
 * T-529 R3 - hands a just-saved event to the outage print. The store tablet only (a phone has no snapshot, no stands and no printer). It prints nothing
 * while online; offline it prints one ticket per station (orders) or one slip (refills), once per event (`outage-replay.ts`). The shell's
 * `useOutageReplay` catches what was saved before the poll said Offline. Copies are the till's own (T-546), paper width and font this tablet's saved printer (W-05); none saved prints 58 mm. A failed ticket is kept for Reprint; the order is already in the outbox.
 */
import { useCallback } from 'react';
import { getMeta, setMeta } from '@/lib/pos-device';
import { lastPrintFailure, printLines } from '@/lib/pos-print/adapter';
import { layoutOfDevice } from '@/lib/pos-print/device-layout';
import { loadSavedPrinter, type SavedPrinter } from '@/lib/pos-print/native';
import { printSettingsOf } from '../_payment/logic';
import type { MenuLike } from '../_orders/menu-filter';
import type { PosContextValue } from '../_shell/pos-context';
import { reportOutage, reportOutageError } from './outage-jobs';
import type { OutageDeps, TableSeating } from './outage-print';
import { printUnprinted, type OutageEvent } from './outage-replay';

const clock = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Everything the outage print needs from the tablet, or null while the cached snapshot has no menu. A missing till number stays null (the ticket says `K-—`). */
export function outageDeps(i: { online: boolean; snapshot: PosContextValue['ordersSnapshot']; tableLabels: Record<string, string | null>; seating?: Record<string, TableSeating>; /** W-05: this tablet's saved printer (paper width and font); null = none saved yet. */ device: SavedPrinter | null }): OutageDeps | null {
  if (!i.snapshot?.menu) return null;
  const { layout, copies } = printSettingsOf({ receiptCopies: i.snapshot.payment?.store.receiptCopies ?? 1 }, layoutOfDevice(i.device));
  return {
    online: i.online,
    menu: i.snapshot.menu as MenuLike,
    stands: i.snapshot.stands,
    terminalNo: i.snapshot.payment?.store.terminalNo ?? null,
    layout,
    copies,
    sentAtLocal: clock(new Date()),
    tableLabels: i.tableLabels,
    seating: i.seating,
    printLines,
    lastPrintFailure,
    getMeta,
    setMeta,
  };
}

export function useOutagePrint(pos: Pick<PosContextValue, 'paired' | 'online' | 'ordersSnapshot'> | null, tableLabels: () => Record<string, string | null>, seating?: () => Record<string, TableSeating>) {
  const snapshot = pos?.ordersSnapshot ?? null;
  const paired = pos?.paired ?? false;
  const online = pos?.online ?? true;
  return useCallback(
    async (event: OutageEvent): Promise<void> => {
      const deps = paired ? outageDeps({ online, snapshot, tableLabels: tableLabels(), seating: seating?.(), device: await loadSavedPrinter().catch(() => null) }) : null;
      if (!deps) return;
      try {
        reportOutage(await printUnprinted(deps, [event]));
      } catch (err) {
        console.error('[pos outage print] the outage print failed', err);
        reportOutageError(); // the order is saved; a paper problem must never turn into a failed send, but it must show
      }
    },
    [paired, online, snapshot, tableLabels, seating],
  );
}

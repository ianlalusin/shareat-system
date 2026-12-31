'use client';

/**
 * T-672 S2 - the controls on a Packages row that edit in place: the price cell (Enter saves, Escape cancels, a refusal is said in words under the cell),
 * the on/off switch and the kitchen select. Each calls one server action and shows its answer; none of them leaves the page.
 */
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { Select, Switch } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { copyPriceToStoreAction, movePackageAction, quickKitchenAction, quickPriceAction, quickSwitchAction, type RowResult } from './package-actions';
import type { PackageRow, StationChoice } from './one-page-data';
import { MoneyBox } from './MoneyBox';

/** One menu hour's price row (the domain's `SellsSlot`, taken from the row type so this client file never imports the domain barrel). */
type SellsSlot = PackageRow['slots'][number];

/** One server answer, kept where the control can show it. */
function useAnswer() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (call: () => Promise<RowResult>, onOk?: () => void, onFail?: () => void): void => {
    setError(null);
    start(async () => {
      const r = await call();
      if (r.ok) onOk?.();
      else {
        setError(r.error);
        onFail?.();
      }
    });
  };
  return { pending, error, run, clear: () => setError(null) };
}

/** The price rows as the actions read them: `slot`, `amount`, `bundle`, `extra`, once per row in order. */
export function priceRows(fd: FormData, slots: readonly SellsSlot[], replace?: { index: number; amount: string }): void {
  slots.forEach((s, i) => {
    fd.append('slot', s.daypartId ?? 'all');
    fd.append('amount', replace && replace.index === i ? replace.amount : (s.amount ?? ''));
    fd.append('bundle', s.bundleHeads === null ? '' : String(s.bundleHeads));
    fd.append('extra', s.bundleHeads === null ? '' : (s.extraHeadAmount ?? '0.00'));
  });
}

export interface PriceCellProps {
  storeId: string;
  variantId: string;
  slots: SellsSlot[];
  slotIndex: number;
  /** Why the cell cannot be edited, in words; null = editable. */
  lockedBecause: string | null;
  /** A package is priced per guest (the default); an à la carte item is priced each (T-672 S4). */
  each?: boolean;
}

export function PriceCell({ storeId, variantId, slots, slotIndex, lockedBecause, each = false }: PriceCellProps) {
  const slot = slots[slotIndex];
  if (!slot) return null;
  const label = slot.daypartName ?? (each ? 'Store' : 'Price');
  const save = (next: string): Promise<RowResult> => {
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('variantId', variantId);
    priceRows(fd, slots, { index: slotIndex, amount: next });
    return quickPriceAction(fd);
  };
  return (
    <label className="inline-flex flex-wrap items-center gap-2 text-xs text-muted">
      {/* T-682: the menu-hour label has a FIXED slot (empty when the package has one price) so every box starts and ends in the same place. */}
      <span className={each ? 'hidden' : `w-11 shrink-0 truncate${slots.length > 1 || slot.daypartName ? '' : ' max-sm:hidden'}`} data-testid="price-label-slot">
        {slots.length > 1 || slot.daypartName ? label : null}
      </span>
      <span aria-hidden="true" className="w-3 shrink-0">₱</span>
      <MoneyBox
        label={each ? `${label} price` : `${label} price per head`}
        value={slot.amount ?? ''}
        onSave={save}
        disabled={lockedBecause !== null}
        title={lockedBecause ?? 'Type a price and press Enter to save, Escape to cancel'}
        className="basis-24 grow-0 shrink-0 min-w-0 max-sm:shrink max-sm:basis-auto max-sm:w-full max-sm:max-w-20"
      />
    </label>
  );
}

export interface RowSwitchProps {
  storeId: string;
  name: string;
  variantId: string;
  on: boolean;
  slots: SellsSlot[];
  lockedBecause: string | null;
  /** A refill: free, no price rows; switching on needs none. */
  free?: boolean;
  /** T-702: the item has no route to an active kitchen station here. It cannot be switched ON (it can always be switched off). */
  noKitchen?: boolean;
  /** Why an off row with a missing price cannot be switched on, where "Edit" is not the place to set it. */
  unpricedWords?: string;
}

export function RowSwitch({ storeId, name, variantId, on, slots, lockedBecause, free = false, noKitchen = false, unpricedWords = 'Set a price first (Edit).' }: RowSwitchProps) {
  const { pending, error, run } = useAnswer();
  const unpriced = !free && !on && slots.some((s) => s.amount === null);
  const blocked = lockedBecause ?? (!on && noKitchen ? 'Pick a kitchen first.' : unpriced ? unpricedWords : null);
  const flip = (): void => {
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('variantId', variantId);
    fd.set('mode', on ? 'off' : 'on');
    if (free) fd.set('free', '1');
    else if (!on) priceRows(fd, slots);
    run(() => quickSwitchAction(fd));
  };
  return (
    <div className="flex flex-col items-start">
      <Switch on={on} label={`${name} at this store`} blockedBecause={blocked} busy={pending} onToggle={flip} />
      {error && (
        <p role="alert" className="max-w-56 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function KitchenPick({ storeId, itemId, stationId, stations, lockedBecause }: { storeId: string; itemId: string; stationId: string | null; stations: StationChoice[]; lockedBecause: string | null }) {
  const { pending, error, run } = useAnswer();
  const [value, setValue] = useState(stationId ?? '');
  const change = (next: string): void => {
    setValue(next);
    if (!next) return;
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('itemId', itemId);
    fd.set('stationId', next);
    run(
      () => quickKitchenAction(fd),
      undefined,
      () => setValue(stationId ?? ''),
    );
  };
  return (
    <div className="flex flex-col">
      <Select
        aria-label="Kitchen station"
        value={value}
        disabled={lockedBecause !== null || pending}
        title={lockedBecause ?? undefined}
        invalid={value === ''}
        onChange={(e) => change(e.target.value)}
        className="w-full md:px-2"
      >
        {value === '' && <option value="">Pick a station</option>}
        {stations.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
      {error && (
        <p role="alert" className="max-w-56 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export interface MoreActionsProps {
  storeId: string;
  itemId: string;
  name: string;
  variantId: string;
  slots: SellsSlot[];
  otherStores: { id: string; name: string }[];
  canPrice: boolean;
  canManage: boolean;
}

/** The actions behind a package row's ⋯: copy its price to another store, move it up or down, and (on the catalogue, where it belongs) retire it. */
export function MoreActions({ storeId, itemId, name, variantId, slots, otherStores, canPrice, canManage }: MoreActionsProps) {
  const { pending, error, run } = useAnswer();
  const [said, setSaid] = useState<string | null>(null);
  const call = (make: () => FormData, action: (fd: FormData) => Promise<RowResult>): void => {
    setSaid(null);
    run(() => action(make()), () => setSaid('Done.'));
  };
  const copy = (target: { id: string }): FormData => {
    const fd = new FormData();
    fd.set('storeId', target.id);
    fd.set('variantId', variantId);
    priceRows(fd, slots);
    return fd;
  };
  const move = (direction: 'up' | 'down'): FormData => {
    const fd = new FormData();
    fd.set('itemId', itemId);
    fd.set('direction', direction);
    return fd;
  };
  const item = 'inline-flex min-h-11 w-full items-center rounded-[8px] px-2 text-left hover:bg-canvas disabled:cursor-not-allowed disabled:text-muted';
  return (
    <>
        {canPrice && otherStores.map((o) => (
          <button key={o.id} type="button" className={item} disabled={pending} onClick={() => call(() => copy(o), copyPriceToStoreAction)}>
            {`Copy price to ${o.name}`}
          </button>
        ))}
        {canManage && (
          <>
            <button type="button" className={item} disabled={pending} onClick={() => call(() => move('up'), movePackageAction)}>
              Move up
            </button>
            <button type="button" className={item} disabled={pending} onClick={() => call(() => move('down'), movePackageAction)}>
              Move down
            </button>
            <Link href={`/menu/items/${itemId}`} className={NAV_LINK}>
              Retire (on the item page)
            </Link>
          </>
        )}
        {said && !error && (
          <p role="status" className="px-2 text-xs text-success">
            {said}
          </p>
        )}
        {error && (
          <p role="alert" className="px-2 text-xs text-danger">
            {error}
          </p>
        )}
    </>
  );
}

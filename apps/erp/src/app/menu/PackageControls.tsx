'use client';

/**
 * T-672 S2 - the controls on a Packages row that edit in place: the price cell (Enter saves, Escape cancels, a refusal is said in words under the cell),
 * the on/off switch and the kitchen select. Each calls one server action and shows its answer; none of them leaves the page.
 */
import { useId, useState, useTransition, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { Select, Switch } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { copyPriceToStoreAction, movePackageAction, quickKitchenAction, quickPriceAction, quickSwitchAction, type RowResult } from './package-actions';
import type { PackageRow, StationChoice } from './one-page-data';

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

const plain = (v: string): string => v.replace(/,/g, '').trim();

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
  const original = slot?.amount ?? '';
  const [value, setValue] = useState(original);
  const { pending, error, run, clear } = useAnswer();
  const errorId = useId();
  if (!slot) return null;
  const label = slot.daypartName ?? (each ? 'Store' : 'Price');
  const save = (): void => {
    const next = plain(value);
    if (next === plain(original)) return;
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('variantId', variantId);
    priceRows(fd, slots, { index: slotIndex, amount: next });
    run(() => quickPriceAction(fd));
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setValue(original);
      clear();
      e.currentTarget.blur();
    }
  };
  return (
    <div className="flex flex-col">
      <label className="inline-flex items-center gap-1.5 text-xs text-muted">
        {/* T-682: the menu-hour label has a FIXED slot (empty when the package has one price) so every box starts and ends in the same place. */}
        <span className={each ? 'hidden' : `w-11 shrink-0 truncate${slots.length > 1 || slot.daypartName ? '' : ' max-sm:hidden'}`} data-testid="price-label-slot">
          {slots.length > 1 || slot.daypartName ? label : null}
        </span>
        <span aria-hidden="true" className="w-3 shrink-0">₱</span>
        <input
          type="text"
          inputMode="decimal"
          value={value}
          disabled={lockedBecause !== null || pending}
          title={lockedBecause ?? 'Type a price and press Enter to save, Escape to cancel'}
          aria-label={each ? `${label} price` : `${label} price per head`}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKey}
          data-erp-control="single"
          className="min-h-11 basis-24 grow-0 shrink-0 min-w-0 max-sm:shrink max-sm:basis-auto max-sm:w-full max-sm:max-w-20 rounded-[12px] border border-field-border bg-field px-3 py-2 text-right text-sm tabular-nums text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:bg-canvas disabled:text-muted aria-[invalid=true]:border-danger"
        />
      </label>
      {error && (
        <p id={errorId} role="alert" className="max-w-56 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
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
}

export function RowSwitch({ storeId, name, variantId, on, slots, lockedBecause, free = false, noKitchen = false }: RowSwitchProps) {
  const { pending, error, run } = useAnswer();
  const unpriced = !free && !on && slots.some((s) => s.amount === null);
  const blocked = lockedBecause ?? (!on && noKitchen ? 'Pick a kitchen first.' : unpriced ? 'Set a price first (Edit).' : null);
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

export interface RowMoreProps {
  storeId: string;
  itemId: string;
  name: string;
  variantId: string;
  slots: SellsSlot[];
  otherStores: { id: string; name: string }[];
  canPrice: boolean;
  canManage: boolean;
}

/** The ⋯ menu of a package row: copy its price to another store, move it up or down, and (on the catalogue, where it belongs) retire it. */
export function RowMore(props: RowMoreProps) {
  return (
    <details className="relative">
      <summary className="inline-flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-full text-muted hover:text-ink" aria-label={`More for ${props.name}`}>
        ⋯
      </summary>
      <div className="absolute right-0 z-20 mt-1 flex w-60 flex-col rounded-[12px] border border-surface-border bg-surface p-2 text-sm shadow-lg">
        <MoreActions {...props} />
      </div>
    </details>
  );
}

/** The actions behind a package row's ⋯: the laptop menu and the phone sheet render this same list, so both call the same handlers. */
export function MoreActions({ storeId, itemId, name, variantId, slots, otherStores, canPrice, canManage }: RowMoreProps) {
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
        {otherStores.map((o) => (
          <button key={o.id} type="button" className={item} disabled={!canPrice || pending} title={canPrice ? undefined : 'You can see prices but not change them.'} onClick={() => call(() => copy(o), copyPriceToStoreAction)}>
            {`Copy price to ${o.name}`}
          </button>
        ))}
        <button type="button" className={item} disabled={!canManage || pending} title={canManage ? undefined : 'Only a menu manager can rearrange the menu.'} onClick={() => call(() => move('up'), movePackageAction)}>
          Move up
        </button>
        <button type="button" className={item} disabled={!canManage || pending} title={canManage ? undefined : 'Only a menu manager can rearrange the menu.'} onClick={() => call(() => move('down'), movePackageAction)}>
          Move down
        </button>
        <Link href={`/menu/items/${itemId}`} className={NAV_LINK}>
          Retire (on the item page)
        </Link>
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

'use client';

/**
 * T-672 S4 - the controls of a Flavours row and the add form above the list: the price change at this store (Enter saves, Escape cancels), the on/off switch, Rename, and
 * Move up / down. Each calls one server action (`item-actions.ts`, the T-653 domain functions) and shows its answer in words; none leaves the page.
 */
import { useId, useState, useTransition, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { Button, Dialog, Switch } from '@/components/ui';
import { addFlavourTabAction, flavourSwitchAction, moveFlavourAction, renameFlavourTabAction, startFlavourListTabAction } from './item-actions';
import type { RowResult } from './package-actions';

function useAnswer() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (call: () => Promise<RowResult>, onOk?: () => void): void => {
    setError(null);
    start(async () => {
      const r = await call();
      if (r.ok) onOk?.();
      else setError(r.error);
    });
  };
  return { pending, error, run, clear: () => setError(null) };
}

const plain = (v: string): string => v.replace(/,/g, '').trim();

export function FlavourDeltaCell({ storeId, id, name, delta, on, lockedBecause }: { storeId: string; id: string; name: string; delta: string | null; on: boolean; lockedBecause: string | null }) {
  const original = delta ?? '';
  const [value, setValue] = useState(original);
  const { pending, error, run, clear } = useAnswer();
  const errorId = useId();
  const save = (): void => {
    const next = plain(value);
    if (next === plain(original) || next === '') return;
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('optionValueId', id);
    fd.set('mode', 'on');
    fd.set('priceDelta', next);
    run(() => flavourSwitchAction(fd));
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
      <label className="inline-flex items-center gap-2 text-xs text-muted">
        <span aria-hidden="true">±₱</span>
        <input
          type="text"
          inputMode="decimal"
          value={on ? value : ''}
          placeholder="—"
          disabled={lockedBecause !== null || !on || pending}
          title={lockedBecause ?? (on ? 'Type the price change (0.00 for none) and press Enter to save, Escape to cancel' : 'Switch it on at this store first')}
          aria-label={`${name} price change at this store`}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={onKey}
          data-erp-control="single"
          className="min-h-11 w-full max-w-24 rounded-[12px] border border-field-border bg-field px-4 py-2 text-right text-sm tabular-nums text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:bg-canvas disabled:text-muted aria-[invalid=true]:border-danger"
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

export function FlavourSwitch({ storeId, id, name, on, lockedBecause }: { storeId: string; id: string; name: string; on: boolean; lockedBecause: string | null }) {
  const { pending, error, run } = useAnswer();
  const flip = (): void => {
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('optionValueId', id);
    fd.set('mode', on ? 'off' : 'on');
    // Switching on starts with "no change"; the price cell edits it after.
    if (!on) fd.set('priceDelta', '0.00');
    run(() => flavourSwitchAction(fd));
  };
  return (
    <div className="flex flex-col items-start">
      <Switch on={on} label={`${name} at this store`} blockedBecause={lockedBecause} busy={pending} onToggle={flip} />
      {error && (
        <p role="alert" className="max-w-56 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function RenameFlavour({ id, name, lockedBecause, canManage = false }: { id: string; name: string; lockedBecause: string | null; canManage?: boolean }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(name);
  const { pending, error, run } = useAnswer();
  const save = (): void => {
    const fd = new FormData();
    fd.set('id', id);
    fd.set('name', value);
    run(() => renameFlavourTabAction(fd), () => setOpen(false));
  };
  return (
    <>
      <Button type="button" variant="secondary" icon={null} disabled={lockedBecause !== null} title={lockedBecause ?? undefined} aria-label={`Rename ${name}`} onClick={() => setOpen(true)}>
        Rename
      </Button>
      {open && (
        <Dialog
          open
          onClose={() => setOpen(false)}
          size="sm"
          title={`Rename ${name}`}
          description="Every package and refill that uses this flavour shows the new name."
          footer={
            <>
              {error && (
                <p role="alert" className="w-full text-sm text-danger">
                  {error}
                </p>
              )}
              <Button type="button" variant="secondary" icon={null} onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="button" variant="primary" icon="save" disabled={pending || value.trim() === '' || value.trim() === name} onClick={save}>
                Save name
              </Button>
            </>
          }
        >
          <input
            type="text"
            aria-label="Flavour name"
            value={value}
            maxLength={60}
            onChange={(e) => setValue(e.target.value)}
            data-erp-control="single"
            className="min-h-11 w-full rounded-[12px] border border-field-border bg-field px-4 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
          />
          {canManage && (
            <div className="mt-4 border-t border-surface-border pt-4">
              <Link href="/menu/flavours" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
                Retire (on the flavours page)
              </Link>
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}

/** Move up / Move down / Retire: the ⋯ list on a laptop and the stacked sheet lines on a phone render this same list. */
export function FlavourMore({ groupId, id, name, canManage }: { groupId: string; id: string; name: string; canManage: boolean }) {
  const { pending, error, run } = useAnswer();
  const move = (direction: 'up' | 'down'): void => {
    const fd = new FormData();
    fd.set('optionGroupId', groupId);
    fd.set('id', id);
    fd.set('direction', direction);
    run(() => moveFlavourAction(fd));
  };
  const item = 'inline-flex min-h-11 w-full items-center rounded-[8px] px-2 text-left text-sm hover:bg-canvas disabled:cursor-not-allowed disabled:text-muted';
  const why = canManage ? undefined : 'Only a menu manager can rearrange flavours.';
  return (
    <div className="flex flex-col" aria-label={`More for ${name}`}>
      <button type="button" className={item} disabled={!canManage || pending} title={why} onClick={() => move('up')}>
        Move up
      </button>
      <button type="button" className={item} disabled={!canManage || pending} title={why} onClick={() => move('down')}>
        Move down
      </button>
      <Link href="/menu/flavours" className={`${item} underline underline-offset-4`}>
        Retire (on the flavours page)
      </Link>
      {error && (
        <p role="alert" className="px-2 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function AddFlavour({ disabledBecause }: { disabledBecause: string | null }) {
  const [value, setValue] = useState('');
  const { pending, error, run } = useAnswer();
  const add = (): void => {
    const fd = new FormData();
    fd.set('name', value);
    run(() => addFlavourTabAction(fd), () => setValue(''));
  };
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        add();
      }}
    >
      <input
        type="text"
        aria-label="New flavour"
        placeholder="New flavour, e.g. Garlic"
        value={value}
        maxLength={60}
        disabled={disabledBecause !== null || pending}
        title={disabledBecause ?? undefined}
        onChange={(e) => setValue(e.target.value)}
        data-erp-control="single"
        className="min-h-11 w-full max-w-56 rounded-[12px] border border-field-border bg-field px-4 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:bg-canvas"
      />
      <Button type="submit" variant="secondary" icon={null} disabled={disabledBecause !== null || pending || value.trim() === ''}>
        Add flavour
      </Button>
      {error && (
        <p role="alert" className="w-full text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

export function StartFlavourList() {
  const { pending, error, run } = useAnswer();
  return (
    <div className="space-y-2">
      <Button type="button" variant="primary" icon={null} disabled={pending} onClick={() => run(() => startFlavourListTabAction())}>
        Start your flavour list
      </Button>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

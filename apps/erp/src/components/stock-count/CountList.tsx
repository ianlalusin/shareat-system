'use client';

/**
 * The long list both count screens type into (T-783): every item, one compact row, saved as the person goes.
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { decimal, multiplyToMoney } from '@shareat/core/money';
import { peso } from '@/lib/format';
import { Input, EmptyNote } from '@/components/ui';
import { CountBox } from './CountBox';
import { DraftRow, draftRow, hasUnsaved, plain, type SaveResult } from './draft-row';

export interface CountListRow {
  readonly itemId: string;
  readonly name: string;
  readonly unit: string;
  /** Quantity, then cost per unit when the list has one. */
  readonly values: readonly string[];
  /** What the books hold here now (everyday count only). */
  readonly books?: string | null;
  readonly note?: string | null;
  /** The same item counted in other rooms (opening count). */
  readonly others?: readonly { readonly room: string; readonly quantity: string }[];
}

export interface CountListProps {
  /** The count: a session id, or the store of an opening count. */
  readonly scope: string;
  readonly roomId: string;
  readonly roomName: string;
  readonly rows: readonly CountListRow[];
  /** Server clock when `rows` was read. */
  readonly readAt: number;
  readonly withCost: boolean;
  /** `text` draws the figures with no boxes. */
  readonly mode: 'edit' | 'locked' | 'text';
  readonly send: (itemId: string, values: readonly string[], changed: readonly boolean[]) => Promise<SaveResult>;
  /** Under the search line, in the part that stays in view. */
  readonly summary?: ReactNode;
  readonly actions?: ReactNode;
}

const thousandths = (v: string): bigint | null => {
  const m = /^(\d+)(?:\.(\d{0,3}))?$/.exec(v.trim());
  return m ? BigInt(m[1]!) * 1000n + BigInt((m[2] ?? '').padEnd(3, '0')) : null;
};
const asQuantity = (t: bigint) => `${t / 1000n}.${String(t % 1000n).padStart(3, '0')}`;

function valueOf(quantity: string, cost: string): string {
  if (!quantity.trim() || !cost.trim()) return '—';
  try {
    return peso(multiplyToMoney(decimal(plain(quantity), '14,3'), decimal(plain(cost), '14,4')));
  } catch {
    return '—';
  }
}

const isBlank = (row: DraftRow) => row.getState().saved[0]!.trim() === '';

function Row({ row, data, roomName, withCost, mode, shown }: { row: DraftRow; data: CountListRow; roomName: string; withCost: boolean; mode: CountListProps['mode']; shown: boolean }) {
  const state = useSyncExternalStore(row.subscribe, row.getState, row.getState);
  const quantity = state.values[0]!;
  const cost = state.values[1] ?? '';
  let total: string | null = null;
  if (data.others?.length) {
    const parts = [...data.others, ...(quantity.trim() ? [{ room: roomName, quantity }] : [])];
    const sum = parts.reduce((n, p) => n + (thousandths(plain(p.quantity)) ?? 0n), 0n);
    total = `All rooms ${asQuantity(sum)} (${parts.map((p) => `${p.room} ${p.quantity}`).join(', ')})`;
  }
  const invalid = state.status === 'error';
  return (
    <li data-count-row={data.itemId} hidden={!shown} className="border-b border-surface-border py-1">
      {/* Two boxes leave no room for a name on a phone: there it takes its own line. */}
      <div className={`flex items-center justify-end gap-2 ${withCost ? 'flex-wrap sm:flex-nowrap' : ''}`}>
        <div className={`min-w-0 flex-1 ${withCost ? 'basis-full sm:basis-0' : ''}`}>
          <p data-count-name className="text-sm font-medium break-words">{data.name}</p>
          {data.books !== undefined && <p className="text-xs text-muted">{data.books === null ? 'Not on the books' : `Books ${data.books}`}</p>}
          {total && <p className="text-xs text-muted">{total}</p>}
          {data.note && <p className="text-xs text-muted">{data.note}</p>}
        </div>
        <span className="w-8 shrink-0 text-xs text-muted">{data.unit}</span>
        {mode === 'text' ? (
          <>
            <span className="w-20 shrink-0 text-right text-sm tabular-nums">{quantity || 'Not counted'}</span>
            {withCost && <span className="w-20 shrink-0 text-right text-sm tabular-nums">{cost || '—'}</span>}
          </>
        ) : (
          <>
            <CountBox row={row} index={0} value={quantity} column="quantity" label={`Quantity (${data.unit}) of ${data.name}`} readOnly={mode === 'locked'} invalid={invalid} />
            {withCost && <CountBox row={row} index={1} value={cost} column="cost" label={`Cost per ${data.unit} of ${data.name}`} readOnly={mode === 'locked'} invalid={invalid} />}
          </>
        )}
        {withCost && <span className="hidden w-28 shrink-0 text-right text-sm tabular-nums md:block">{valueOf(quantity, cost)}</span>}
        {mode === 'edit' && (
          <span role="status" className="w-12 shrink-0 text-xs text-muted">
            {state.status === 'saving' ? 'Saving' : state.status === 'saved' ? 'Saved' : ''}
          </span>
        )}
      </div>
      {state.error && (
        <p role="alert" className="text-xs text-danger">
          {state.error}
        </p>
      )}
    </li>
  );
}

export function CountList({ scope, roomId, roomName, rows, readAt, withCost, mode, send, summary, actions }: CountListProps) {
  const [search, setSearch] = useState('');
  // The blanks as they were when the filter was ticked, so a row does not vanish while it is being typed in.
  const [blankOnly, setBlankOnly] = useState<ReadonlySet<string> | null>(null);
  const [, setTick] = useState(0);

  const drafts = rows.map((data) =>
    draftRow(scope, `${roomId}:${data.itemId}`, () => new DraftRow(`${data.name} (${roomName})`, data.values, (v, c) => send(data.itemId, v, c), readAt)),
  );

  useEffect(() => {
    rows.forEach((data, i) => {
      // A list mounted again saves through its own component, not the one that first made the row.
      drafts[i]!.send = (v, c) => send(data.itemId, v, c);
      if (mode === 'edit') drafts[i]!.adopt(data.values, readAt);
      else drafts[i]!.reset(data.values, readAt);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new page read is the only reason to adopt
  }, [rows, readAt, send, mode]);

  // "Counted X of Y" follows every save.
  const ids = rows.map((r) => r.itemId).join();
  useEffect(() => {
    const offs = drafts.map((d) => d.subscribe(() => setTick((t) => t + 1)));
    return () => offs.forEach((off) => off());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rows are the same objects for the same ids
  }, [scope, roomId, ids]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (hasUnsaved(scope)) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [scope]);

  const counted = drafts.filter((d) => !isBlank(d)).length;
  const q = search.trim().toLowerCase();
  const shown = rows.map((r) => (q === '' || r.name.toLowerCase().includes(q)) && (blankOnly === null || blankOnly.has(r.itemId)));

  return (
    <div>
      {/* Stays in view while the list scrolls. A phone has its own sticky top bar (h-14); from md the page owns the top edge. */}
      <div className="sticky top-14 z-20 -mx-4 border-b border-surface-border bg-canvas px-4 py-2 md:top-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Input type="search" aria-label="Search items" placeholder="Search items" value={search} onChange={(e) => setSearch(e.target.value)} className="min-w-40 flex-1" />
          <label className="inline-flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={blankOnly !== null}
              onChange={(e) => setBlankOnly(e.target.checked ? new Set(rows.filter((_, i) => isBlank(drafts[i]!)).map((r) => r.itemId)) : null)}
            />
            Blank only
          </label>
          <p className="text-sm font-semibold tabular-nums">
            Counted {counted} of {rows.length}
          </p>
          {actions}
        </div>
        {summary}
      </div>
      <ul aria-label={`Items to count, ${roomName}`}>
        {rows.map((data, i) => (
          <Row key={data.itemId} row={drafts[i]!} data={data} roomName={roomName} withCost={withCost} mode={mode} shown={shown[i]!} />
        ))}
      </ul>
      {rows.length === 0 ? (
        <EmptyNote>There are no items to count.</EmptyNote>
      ) : (
        !shown.some(Boolean) && <EmptyNote>No items match.</EmptyNote>
      )}
    </div>
  );
}

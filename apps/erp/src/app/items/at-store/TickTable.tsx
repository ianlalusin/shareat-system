'use client';

/**
 * T-696 - the table of "Items at this store": one row per item, three ticks (Buy, A la carte, Other stores). A tick saves at once: it flips on the
 * screen first, the server action does the real work, and a refusal flips it back and says why in the row. The domain is the only gate; this only draws.
 * Desktop is a table (the header names the three columns); on a phone each row stacks: the name, then the three ticks on one line, 44px to tap.
 */
import { useState } from 'react';
import Link from 'next/link';
import { Checkbox } from '@/components/ui';
import { setItemTickAction } from './actions';
import { TICK_FLAGS, type TickFlag, type TickItem, type Ticks } from './rows';

export interface TickTableRow {
  item: TickItem;
  indented: boolean;
}

const COLUMN: Record<TickFlag, { full: string; short: string }> = {
  purchasable: { full: 'Bought from supplier', short: 'Buy' },
  retail: { full: 'Sold à la carte', short: 'À la carte' },
  wholesale: { full: 'Sold to other stores', short: 'Other stores' },
};

const GRID = 'md:grid md:grid-cols-[minmax(0,2.5fr)_minmax(0,1.2fr)_repeat(3,minmax(0,1fr))] md:items-center md:gap-4';

type Note = { kind: 'error' | 'info'; text: string };

export function offlineOrFailedSentence(online: boolean): string {
  return online ? 'That did not save. Try again.' : 'You are offline. Check the internet and try again.';
}

export function TickTable({ storeId, rows }: { storeId: string; rows: readonly TickTableRow[] }) {
  // What the person just did, by `${itemId}:${flag}`, ahead of the server; a failed save removes its entry (the tick flips back).
  const [local, setLocal] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState<Record<string, Note | undefined>>({});

  const valueOf = (item: TickItem, flag: TickFlag): boolean => local[`${item.id}:${flag}`] ?? item.ticks[flag];

  async function toggle(item: TickItem, flag: TickFlag, on: boolean): Promise<void> {
    const key = `${item.id}:${flag}`;
    setLocal((m) => ({ ...m, [key]: on }));
    setBusy((m) => ({ ...m, [key]: true }));
    setNotes((m) => ({ ...m, [item.id]: undefined }));
    const revert = (): void =>
      setLocal((m) => {
        const next = { ...m };
        delete next[key];
        return next;
      });
    try {
      const r = await setItemTickAction({ storeId, itemId: item.id, flag, on });
      if (!r.ok) {
        revert();
        setNotes((m) => ({ ...m, [item.id]: { kind: 'error', text: r.sentence } }));
      } else {
        const parts = [
          r.switchedOff > 0 ? `Switched off ${r.switchedOff} menu ${r.switchedOff === 1 ? 'item' : 'items'} at this store.` : null,
          r.message,
        ].filter((p): p is string => p !== null);
        if (parts.length > 0) setNotes((m) => ({ ...m, [item.id]: { kind: 'info', text: parts.join(' ') } }));
      }
    } catch {
      revert();
      const online = typeof navigator === 'undefined' ? true : navigator.onLine;
      setNotes((m) => ({ ...m, [item.id]: { kind: 'error', text: offlineOrFailedSentence(online) } }));
    } finally {
      setBusy((m) => {
        const next = { ...m };
        delete next[key];
        return next;
      });
    }
  }

  return (
    <div role="table" aria-label="Items at this store" className="min-w-0 rounded-lg border border-surface-border bg-surface text-sm">
      <div role="row" className={`hidden border-b border-surface-border bg-canvas px-4 py-2 font-medium ${GRID}`}>
        <span role="columnheader">Item</span>
        <span role="columnheader">Category</span>
        {TICK_FLAGS.map((f) => (
          <span key={f} role="columnheader">{COLUMN[f].full}</span>
        ))}
      </div>
      {rows.map(({ item, indented }) => {
        const note = notes[item.id];
        return (
          <div key={item.id} role="row" data-item-id={item.id} className="border-b border-surface-border px-4 py-2 last:border-0">
            <div className={GRID}>
              <div role="cell" className={`min-w-0 ${indented ? 'md:pl-4' : ''}`}>
                <Link href={`/items/${item.id}`} className="inline-flex min-h-11 items-center font-medium underline-offset-2 hover:underline">{item.name}</Link>
                <span className="ml-2 font-mono text-xs text-muted">{item.code}</span>
                {item.status !== 'active' && <span className="ml-2 text-xs text-muted">({item.status})</span>}
                {item.categoryLabel && <div className="text-xs text-muted md:hidden">{item.categoryLabel}</div>}
              </div>
              <div role="cell" className="hidden min-w-0 text-xs text-muted md:block">{item.categoryLabel ?? ''}</div>
              <div className="flex flex-wrap items-center gap-x-4 md:contents">
                {TICK_FLAGS.map((flag) => (
                  <TickCell
                    key={flag}
                    item={item}
                    flag={flag}
                    checked={valueOf(item, flag)}
                    busy={busy[`${item.id}:${flag}`] === true}
                    onToggle={(on) => void toggle(item, flag, on)}
                  />
                ))}
              </div>
            </div>
            {note && (
              <p role={note.kind === 'error' ? 'alert' : 'status'} className={`mt-2 text-xs ${note.kind === 'error' ? 'text-danger' : 'text-muted'}`}>
                {note.text}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function defaultWord(orgDefault: Ticks, flag: TickFlag): string {
  return orgDefault[flag] ? 'On' : 'Off';
}

function TickCell({ item, flag, checked, busy, onToggle }: { item: TickItem; flag: TickFlag; checked: boolean; busy: boolean; onToggle: (on: boolean) => void }) {
  const service = item.isService;
  const serviceWords = flag === 'purchasable' ? 'Services are always bought' : 'Services are never sold';
  const differs = !service && checked !== item.orgDefault[flag];
  const label = COLUMN[flag];
  return (
    <div role="cell" className="flex items-center gap-2">
      <Checkbox
        checked={checked}
        disabled={service || busy}
        onChange={(e) => onToggle(e.target.checked)}
        title={service ? serviceWords : undefined}
        aria-label={`${label.full}: ${item.name}`}
        label={<span className="md:sr-only">{label.short}</span>}
      />
      {differs && (
        <span title={`Set for this store; the company default is ${defaultWord(item.orgDefault, flag)}`} className="rounded-full border border-surface-border px-2 text-xs text-muted">
          store
        </span>
      )}
      {service && <span className="sr-only">{serviceWords}</span>}
    </div>
  );
}

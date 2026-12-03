'use client';

/**
 * T-672 S5 - the bulk-move bar of the Kitchen stations tab: tick items (a row checkbox, "Select all" for a group), choose a station, "Move". One server action
 * (`bulkKitchenAction`, one transaction); the answer is said in words under the bar and the page redraws.
 */
import { useState, useTransition } from 'react';
import { Button, Select } from '@/components/ui';
import { bulkKitchenAction } from './package-actions';
import { useBatch } from './ItemControls';
import { moveIds } from './hours-kitchen-helpers';
import type { RoutingRow, StationChoice } from './one-page-data';

export function MoveBar({ storeId, rows, stations, lockedBecause }: { storeId: string; rows: RoutingRow[]; stations: StationChoice[]; lockedBecause: string | null }) {
  const b = useBatch();
  const [stationId, setStationId] = useState('');
  const [pending, start] = useTransition();
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const ticked = rows.filter((r) => b.selected.has(r.itemId));
  if (ticked.length === 0 && !said) return null;
  const change = stationId ? moveIds(rows, b.selected, stationId) : [];
  const move = (): void => {
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('stationId', stationId);
    for (const r of ticked) fd.append('itemId', r.itemId);
    setSaid(null);
    start(async () => {
      const r = await bulkKitchenAction(fd);
      setSaid(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
      if (r.ok) {
        b.clear();
        setStationId('');
      }
    });
  };
  const blocked = lockedBecause ?? (stationId === '' ? 'Choose a station.' : change.length === 0 ? 'Those items already cook there.' : null);
  return (
    <section aria-label="Move the ticked items to a station" className="sticky bottom-2 z-10 space-y-2 rounded-[14px] border border-surface-border bg-surface p-3 shadow-lg max-sm:bottom-20">
      {ticked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">{`Move ${ticked.length} ${ticked.length === 1 ? 'item' : 'items'} to:`}</span>
          <Select aria-label="Station to move to" value={stationId} onChange={(e) => setStationId(e.target.value)} className="min-w-36">
            <option value="">Pick a station</option>
            {stations.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Button type="button" variant="secondary" icon={null} disabled={blocked !== null || pending} title={blocked ?? undefined} onClick={move}>
            {pending ? 'Moving…' : 'Move'}
          </Button>
          <button type="button" className="min-h-11 text-xs text-muted underline underline-offset-4 md:min-h-6" onClick={() => b.clear()}>
            Clear
          </button>
        </div>
      )}
      {said && (
        <p role={said.ok ? 'status' : 'alert'} className={`text-sm ${said.ok ? 'text-ink' : 'text-danger'}`}>
          {said.text}
        </p>
      )}
    </section>
  );
}

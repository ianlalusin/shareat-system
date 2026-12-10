'use client';
/**
 * UX batch §8 (BOSS ruling 4): pick and show only. A gallery of starting layouts for a stockroom; the manager picks one and it is drawn larger as this room's
 * starting layout for this visit. Nothing is saved (no schema, no migration); saving a preset per room is a proposed later task.
 */
import { useState } from 'react';

interface Preset { readonly id: string; readonly name: string; readonly note: string; readonly shelves: readonly (readonly [number, number, number, number])[]; readonly door: readonly [number, number] }

// Each shelf is [x, y, width, height] in a 120 x 80 room; the door is a gap marker on the bottom wall.
const PRESETS: readonly Preset[] = [
  { id: 'galley', name: 'Galley', note: 'Two long walls of shelves, a walkway between.', shelves: [[6, 6, 108, 10], [6, 64, 108, 10]], door: [10, 80] },
  { id: 'l-shape', name: 'L shape', note: 'Shelves on two walls that meet at a corner.', shelves: [[6, 6, 108, 10], [6, 16, 10, 58]], door: [100, 80] },
  { id: 'u-shape', name: 'U shape', note: 'Shelves on three walls. Everything within reach of the middle.', shelves: [[6, 6, 108, 10], [6, 16, 10, 58], [104, 16, 10, 58]], door: [56, 80] },
  { id: 'island', name: 'Island', note: 'Wall shelves plus one island in the middle for sorting.', shelves: [[6, 6, 108, 10], [6, 16, 10, 58], [40, 32, 40, 16]], door: [100, 80] },
  { id: 'aisles', name: 'Aisles', note: 'Three parallel racks, good for a big stockroom.', shelves: [[16, 10, 12, 52], [54, 10, 12, 52], [92, 10, 12, 52]], door: [56, 80] },
];

function Plan({ p, big = false }: { readonly p: Preset; readonly big?: boolean }) {
  return (
    <svg viewBox="0 0 120 80" role="img" aria-label={`${p.name} layout`} className={big ? 'w-full max-w-md' : 'h-20 w-full'}>
      <rect x="2" y="2" width="116" height="76" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-muted" />
      {p.shelves.map(([x, y, w, h], i) => <rect key={i} x={x} y={y} width={w} height={h} rx="1.5" className="fill-ink opacity-70" />)}
      <rect x={p.door[0] - 8} y={p.door[1] - 3} width="16" height="4" className="fill-surface" />
      <text x={p.door[0]} y={p.door[1] - 6} textAnchor="middle" fontSize="6" className="fill-muted">door</text>
    </svg>
  );
}

export function RoomPresets() {
  const [pick, setPick] = useState<string | null>(null);
  const chosen = PRESETS.find((p) => p.id === pick) ?? null;
  return (
    <details className="rounded-[20px] border border-surface-border bg-surface">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-medium">Stockroom layout ideas ({PRESETS.length})</summary>
      <div className="space-y-2 px-4 pb-4">
        <p className="text-xs text-muted">Pick a starting layout. It is shown here for this visit only; it is not saved.</p>
        <ul className="grid grid-cols-2 gap-2 md:grid-cols-5">
          {PRESETS.map((p) => (
            <li key={p.id}>
              <button type="button" aria-pressed={pick === p.id} onClick={() => setPick(p.id)} className={`w-full min-h-11 rounded-[14px] border p-2 text-left text-sm ${pick === p.id ? 'border-ink bg-canvas' : 'border-surface-border'}`}>
                <Plan p={p} />
                <span className="mt-2 block font-medium">{p.name}</span>
              </button>
            </li>
          ))}
        </ul>
        {chosen && (
          <div className="flex flex-wrap items-start gap-4 rounded-[14px] bg-canvas p-2">
            <Plan p={chosen} big />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-semibold">{chosen.name}: starting layout</p>
              <p className="text-muted">{chosen.note}</p>
              <button type="button" onClick={() => setPick(null)} className="mt-2 inline-flex min-h-11 items-center text-sm underline underline-offset-4">Clear</button>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}

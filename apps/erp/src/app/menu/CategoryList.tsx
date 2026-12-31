'use client';

/**
 * T-794 - the menu list as one row per category that opens to its items. A closed category stays in the page, `hidden`, so ticks and typed text survive closing.
 * What a person opened is kept per view (chip + search) while the page lives; a reload starts over.
 */
import { useId, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui';

export interface Section {
  id: string;
  name: string;
  /** "5 items". */
  count: string | null;
  /** "2 need setup". */
  needs: string | null;
  badge?: ReactNode;
  actions?: ReactNode;
  openByDefault: boolean;
  body: ReactNode;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className={`shrink-0 text-muted ${open ? 'rotate-90' : ''}`}>
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

export function CategoryList({ viewKey, sections }: { viewKey: string; sections: Section[] }) {
  const base = useId();
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const key = (id: string): string => `${viewKey}|${id}`;
  const isOpen = (s: Section): boolean => chosen[key(s.id)] ?? s.openByDefault;
  const allOpen = sections.every(isOpen);
  const setAll = (open: boolean): void => setChosen((cur) => ({ ...cur, ...Object.fromEntries(sections.map((s) => [key(s.id), open])) }));
  if (sections.length === 0) return null;
  return (
    <div>
      <div className="flex justify-end">
        <Button type="button" variant="ghost" icon={null} onClick={() => setAll(!allOpen)}>
          {allOpen ? 'Close all' : 'Open all'}
        </Button>
      </div>
      {sections.map((s) => {
        const open = isOpen(s);
        const bodyId = `${base}-${s.id}`;
        return (
          <section key={s.id} aria-label={s.name} data-category={s.id}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-surface-border py-1">
              <h2 className="min-w-0 flex-1 basis-48 text-sm">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={bodyId}
                  className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-[8px] text-left hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
                  onClick={() => setChosen((cur) => ({ ...cur, [key(s.id)]: !open }))}
                >
                  <Chevron open={open} />
                  <span className="min-w-0 break-words font-semibold">{s.name}</span>
                  {s.count && <span className="shrink-0 text-xs text-muted">{s.count}</span>}
                  {s.needs && <span className="shrink-0 text-xs text-danger">{s.needs}</span>}
                </button>
              </h2>
              {s.badge}
              {s.actions && <div className="flex flex-wrap items-center gap-2">{s.actions}</div>}
            </div>
            <div id={bodyId} hidden={!open}>
              {s.body}
            </div>
          </section>
        );
      })}
    </div>
  );
}

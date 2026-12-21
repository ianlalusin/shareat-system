'use client';

/**
 * T-730 S3 - "Add items" on a Categories-tab card. ONE dialog for the whole tab (the list of items is sent once, not once per category): each card's button opens it for
 * that category. A searchable checklist of the à la carte items that sit in OTHER categories, each showing where it is now; tick many, Save moves them all in one
 * transaction (all or nothing). Like `FormModal`, a change of address after the redirect means the save landed (close) or was refused (the banner says why).
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Button, Checkbox, Dialog, DialogActions, Input, EmptyNote } from '@/components/ui';
import { addItemsToCategoryAction } from './actions';

export interface MovableItem {
  id: string;
  name: string;
  categoryId: string;
  categoryName: string;
}

const OpenCtx = createContext<((categoryId: string) => void) | null>(null);

export function AddItemsHost({ categories, items, tab, store, children }: { categories: { id: string; name: string }[]; items: MovableItem[]; tab: string; store: string; children: ReactNode }) {
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const pathname = usePathname();
  const search = useSearchParams();
  const address = `${pathname}?${search?.toString() ?? ''}`;
  const seen = useRef(address);
  const close = (): void => {
    setCategoryId(null);
    setQ('');
    setTicked(new Set());
  };
  useEffect(() => {
    if (seen.current === address) return;
    seen.current = address;
    close();
  }, [address]);
  const category = categories.find((c) => c.id === categoryId) ?? null;
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = useMemo(
    () => items.filter((i) => i.categoryId !== categoryId && words.every((w) => `${i.name} ${i.categoryName}`.toLowerCase().includes(w))),
    [items, categoryId, q], // eslint-disable-line react-hooks/exhaustive-deps -- `words` is derived from q
  );
  const toggle = (id: string): void =>
    setTicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <OpenCtx.Provider value={setCategoryId}>
      {children}
      <Dialog open={category !== null} onClose={close} size="md" title={category ? `Add items to ${category.name}` : 'Add items'} description="Ticked items leave their current category and move here. An item has one category.">
        {category && (
          <form action={addItemsToCategoryAction} className="space-y-2">
            <input type="hidden" name="categoryId" value={categoryId ?? ''} />
            <input type="hidden" name="tab" value={tab} />
            <input type="hidden" name="store" value={store} />
            {[...ticked].map((id) => (
              <input key={id} type="hidden" name="itemId" value={id} />
            ))}
            <Input type="search" aria-label="Search items" placeholder="Search items" value={q} onChange={(e) => setQ(e.target.value)} />
            <ul aria-label="Items to move" className="relative max-h-80 divide-y divide-surface-border overflow-auto">
              {shown.map((i) => (
                <li key={i.id}>
                  <Checkbox
                    label={
                      <span className="flex min-w-0 flex-1 items-center justify-between gap-2 text-sm">
                        <span className="truncate">{i.name}</span>
                        <span className="shrink-0 text-xs text-muted">{i.categoryName}</span>
                      </span>
                    }
                    checked={ticked.has(i.id)}
                    onChange={() => toggle(i.id)}
                  />
                </li>
              ))}
              {shown.length === 0 && <li className="py-2"><EmptyNote>{words.length === 0 ? 'Every à la carte item is already in this category.' : 'No items match the search.'}</EmptyNote></li>}
            </ul>
            <DialogActions>
              <span className="mr-auto text-sm text-muted" role="status">{`${ticked.size} ticked`}</span>
              <Button type="button" variant="secondary" icon={null} onClick={close}>
                Cancel
              </Button>
              <SubmitButton variant="primary" disabled={ticked.size === 0}>
                {ticked.size === 0 ? 'Add items' : `Add ${ticked.size} ${ticked.size === 1 ? 'item' : 'items'}`}
              </SubmitButton>
            </DialogActions>
          </form>
        )}
      </Dialog>
    </OpenCtx.Provider>
  );
}

export function AddItemsButton({ categoryId, name }: { categoryId: string; name: string }) {
  const open = useContext(OpenCtx);
  return (
    <Button type="button" variant="secondary" icon={null} aria-label={`Add items to ${name}`} aria-haspopup="dialog" onClick={() => open?.(categoryId)}>
      Add items
    </Button>
  );
}

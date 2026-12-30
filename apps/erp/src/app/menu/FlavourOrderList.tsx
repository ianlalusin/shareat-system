'use client';

/**
 * Drag-to-reorder wrapper for the Flavours list. Only menu managers (`canManage`) can drag rows;
 * the new order is applied optimistically and persisted through `reorderFlavoursListAction`.
 */
import { useState, useTransition, type DragEvent, type ReactNode } from 'react';
import { MENU_ROW_TAP } from '@/components/ui';
import { reorderFlavoursListAction } from './item-actions';

export interface FlavourOrderItem {
  id: string;
  muted: boolean;
  node: ReactNode;
}

export interface FlavourOrderListProps {
  groupId: string;
  canManage: boolean;
  grid: string;
  items: FlavourOrderItem[];
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

export function FlavourOrderList({ groupId, canManage, grid, items }: FlavourOrderListProps) {
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const itemIds = items.map((i) => i.id);
  const byId = new Map(items.map((i) => [i.id, i]));
  const activeIds = order && sameMembers(order, itemIds) ? order : itemIds;
  const ordered = activeIds.map((id) => byId.get(id)).filter((x): x is FlavourOrderItem => x !== undefined);
  const canDrag = canManage && ordered.length > 1;

  const onDragStart = (id: string) => (e: DragEvent<HTMLLIElement>): void => {
    setDragId(id);
    setError(null);
    setStatus(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', id);
  };

  const onDragOver = (id: string) => (e: DragEvent<HTMLLIElement>): void => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (overId !== id) setOverId(id);
  };

  const onDragLeave = (id: string) => (): void => {
    if (overId === id) setOverId(null);
  };

  const onDrop = (targetId: string) => (e: DragEvent<HTMLLIElement>): void => {
    e.preventDefault();
    const sourceId = dragId || e.dataTransfer.getData('text/plain');
    setDragId(null);
    setOverId(null);
    if (!sourceId || sourceId === targetId) return;
    const from = activeIds.indexOf(sourceId);
    const to = activeIds.indexOf(targetId);
    if (from === -1 || to === -1 || from === to) return;

    const nextIds = [...activeIds];
    const [moved] = nextIds.splice(from, 1);
    nextIds.splice(to, 0, moved!);

    setOrder(nextIds);
    setError(null);
    setStatus(null);

    const fd = new FormData();
    fd.set('optionGroupId', groupId);
    fd.set('ids', JSON.stringify(nextIds));
    start(async () => {
      const r = await reorderFlavoursListAction(fd);
      if (!r.ok) {
        setOrder(null);
        setError(r.error);
      } else {
        setStatus(r.message);
      }
    });
  };

  const onDragEnd = (): void => {
    setDragId(null);
    setOverId(null);
  };

  return (
    <>
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
      {status && !error && (
        <p role="status" className="mt-2 text-xs text-success">
          {status}
        </p>
      )}
      <ul className="divide-y divide-surface-border" aria-busy={pending || undefined}>
        {ordered.map((item) => {
          const isOver = canDrag && overId === item.id && dragId !== item.id;
          const isDragging = canDrag && dragId === item.id;
          const rowClass = [
            MENU_ROW_TAP,
            'flex flex-col gap-2 py-2 text-sm md:gap-0',
            grid,
            item.muted ? 'text-muted' : '',
            canDrag ? 'cursor-grab active:cursor-grabbing' : '',
            isDragging ? 'opacity-60' : '',
            isOver ? 'bg-canvas ring-2 ring-brand/40' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <li
              key={item.id}
              id={`row-${item.id}`}
              data-menu-row=""
              data-drag-item={canDrag ? item.id : undefined}
              draggable={canDrag || undefined}
              onDragStart={canDrag ? onDragStart(item.id) : undefined}
              onDragOver={canDrag ? onDragOver(item.id) : undefined}
              onDragLeave={canDrag ? onDragLeave(item.id) : undefined}
              onDrop={canDrag ? onDrop(item.id) : undefined}
              onDragEnd={canDrag ? onDragEnd : undefined}
              className={rowClass}
            >
              {item.node}
            </li>
          );
        })}
      </ul>
    </>
  );
}

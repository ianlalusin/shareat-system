/**
 * EmptyRow, EmptyNote — UIUX Dec-19 S5. The two small empty messages that sit beside the kit's `EmptyState`:
 * `EmptyRow` inside a table body (one line, action inline after it), `EmptyNote` in a card or section with no table.
 * No illustration, no `'use client'`, no hooks.
 */
import type { ReactNode } from 'react';
import { Td } from './Table';

export interface EmptyRowProps {
  readonly colSpan: number;
  readonly children: ReactNode;
  readonly action?: ReactNode;
}

export interface EmptyNoteProps {
  readonly children: ReactNode;
  readonly action?: ReactNode;
}

export function EmptyRow({ colSpan, children, action }: EmptyRowProps) {
  return (
    <tr>
      <Td colSpan={colSpan} className="py-4 text-muted">
        {children}
        {action ? <> {action}</> : null}
      </Td>
    </tr>
  );
}

export function EmptyNote({ children, action }: EmptyNoteProps) {
  return (
    <p className="text-sm text-muted">
      {children}
      {action ? <> {action}</> : null}
    </p>
  );
}

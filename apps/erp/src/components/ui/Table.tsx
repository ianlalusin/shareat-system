/**
 * Table, Th, Td, NumTd — T-387 S3. `Table` is a horizontally scrolling box around a full-width `<table>`;
 * the header cell is `bg-canvas`; `NumTd` is the numeric column (`tabular-nums text-right`).
 * A caller className is appended on every part. No `'use client'`, no hooks.
 */
import Link from 'next/link';
import type { ButtonHTMLAttributes, ComponentProps, HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from 'react';

const join = (base: string, extra?: string) => (extra ? `${base} ${extra}` : base);

/** T-258/T-411: the ::after box covers the nearest `relative` ancestor — the LinkRow. The ONE copy of this class. */
export const ROW_LINK_STRETCH = "after:absolute after:inset-0 after:content-['']";
/** A row that is one tap target. `relative` is what the RowLink's ::after stretches to; h-11 = 44px minimum. */
export function LinkRow({ className, ...rest }: HTMLAttributes<HTMLTableRowElement>) {
  return <tr className={join('erp-linkrow relative h-11 hover:bg-canvas focus-within:bg-canvas', className)} {...rest} />;
}
/** The row's ONE link: a real anchor with an accessible name (T-258 point 4), stretched over the whole row. */
export function RowLink({ className, ...rest }: ComponentProps<typeof Link>) {
  // data-row-link lets the phone card code find the cell that opens the record (T-786).
  return <Link data-row-link="" className={join(`text-sm underline underline-offset-2 ${ROW_LINK_STRETCH}`, className)} {...rest} />;
}
/** The same stretch for a row that opens a window on this screen instead of a page. */
export function RowButton(props: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'>) {
  return <button type="button" data-row-link="" className={`min-h-11 text-left text-sm underline underline-offset-2 ${ROW_LINK_STRETCH}`} {...props} />;
}
/** Anything else in a linked row (a form, a second link, an input) sits ABOVE the stretched box. */
export function RowAction({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div data-row-action="" className={join('relative z-10 inline-block', className)} {...rest} />;
}

/** Semantic metadata only; layout is the same shared default for every ERP list. */
export interface TableCardSummary {
  readonly title?: string;
  readonly subtitle?: string;
  readonly keys?: readonly string[];
}

/**
 * T-687: cell sides are 16 px (`px-4`). `dense` makes them 8 px for a wide table (reports and aging tables with 6+ columns), without touching its cells: the
 * `[&_th]`/`[&_td]` variants out-rank the cells' own `px-4` (class + element beats one class).
 * T-740: the scroll box is `relative` on purpose. A row's sr-only children (position:absolute) must position against THIS box; in an unpositioned overflow box they escape its clip and grow the page (a blank band at the bottom).
 */
export function Table({ className, children, card, label, dense = false }: { readonly className?: string; readonly children?: ReactNode; readonly card?: TableCardSummary; readonly label?: string; readonly dense?: boolean }) {
  return (
    <div data-table-wrap className="relative min-w-0 overflow-x-auto rounded-[20px] border border-surface-border">
      {/*
        T-543 — `label` is the table's accessible name. A screen reader announces only "table"
        for an unnamed one, and this ERP has ~108 of them. Omitted (`undefined`) means the
        attribute is not rendered at all, so a table without a label is exactly as it was.
      */}
      <table aria-label={label} data-card-title={card?.title} data-card-subtitle={card?.subtitle} data-card-keys={card?.keys?.join('|')} data-dense={dense || undefined} className={join(`w-full border-collapse text-sm text-ink${dense ? ' [&_td]:px-2 [&_th]:px-2' : ''}`, className)}>{children}</table>
    </div>
  );
}

export interface ThProps extends ThHTMLAttributes<HTMLTableCellElement> {
  readonly numeric?: boolean;
}

export function Th({ numeric = false, className, scope = 'col', ...rest }: ThProps) {
  return (
    <th
      scope={scope}
      className={join(`bg-canvas px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted ${numeric ? 'text-right' : 'text-left'}`, className)}
      {...rest}
    />
  );
}

export function Td({ className, ...rest }: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={join('border-t border-surface-border px-4 py-2', className)} {...rest} />;
}

export function NumTd({ className, ...rest }: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={join('border-t border-surface-border px-4 py-2 tabular-nums text-right', className)} {...rest} />;
}

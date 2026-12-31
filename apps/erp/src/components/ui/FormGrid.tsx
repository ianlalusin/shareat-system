/**
 * FormGrid, Field, FieldGroup and FormSection - T-691 (Ian, 6 Dec 2026, docs/tasks/691-form-layout-system.md).
 *
 * ONE FORM IS ONE GRID OF EQUAL TRACKS. Every field spans whole tracks (S = 1, M = 2, L = the row), a section shares the form's
 * column lines (subgrid), and the track count comes from the form's OWN width (a container query, never the viewport): 1 track
 * under 40rem (a phone, a `sm` dialog), 3 from 40rem, 4 from 56rem. A page form is capped at 72rem. No field sets its own width.
 *
 *   S  money, quantity, short code, date, a select with short options        1 track
 *   M  a name, a select with a long option (> 18 characters)                 2 tracks
 *   L  notes, an address, a photo, a table                                   the whole row
 *
 * `Field width="short|code|date|name|long|full"` and `span="wide|full"` stay as aliases of S / M / L, so a call site that already says
 * `width="code"` is S with no edit. `size` is the new spelling. `FormGrid layout` is accepted and ignored (hygiene count only).
 * On a phone a field takes a whole row unless a `FieldGroup` (2, or 3 tiny controls) puts it beside its neighbours.
 *
 * Earlier history: T-384 (adapt to the container), T-445 (content-sized fields, now replaced by the aligned grid), T-448 (hint = (?)).
 *
 * ⚠️ Adopters: `FormGrid` is an inline-size container, which gives it an intrinsic width of 0. Its
 * parent must give it width (a block, or a flex child with `flex-1` or `w-full`; never `w-fit`,
 * inline, or a table cell). It also becomes the containing block for `position: fixed` and
 * `absolute` descendants, so a popover inside it anchors to the grid, not the viewport.
 *
 * No `'use client'` and no hooks, like the other components in this folder, so a server component
 * or a server-action form can import it.
 */
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import type { FieldRule } from '@shareat/domain/field-rules';
import { FieldCheck } from '@/components/forms/FieldCheck';
import { HelpTip } from './HelpTip';
import { SignalTip } from './SignalTip';
import { Select } from './Select';

export interface FormGridProps {
  /** T-691: every layout is now the one aligned track grid. 'fields' | 'grid' | 'pairs' are accepted aliases and ignored. */
  readonly layout?: 'grid' | 'fields' | 'pairs';
  /** T-691: an upper cap on the tracks (default 4). The grid is 1 track under 40rem, 3 from 40rem, 4 from 56rem of its own width. */
  readonly cols?: 2 | 3 | 4;
  readonly className?: string;
  readonly children?: ReactNode;
}

/** A className that still hand-sets the tracks keeps working on the track element itself (a guard violation, not a mode switch). */
const TRACK_CLASS = /(^|:)(grid-cols-|col-span-|grid-template|erp-item-identity)/;

export function FormGrid({ cols = 4, className, children }: FormGridProps) {
  const classes = (className ?? '').split(/\s+/).filter(Boolean);
  const track = classes.filter(c => TRACK_CLASS.test(c)).join(' ');
  const outer = classes.filter(c => !TRACK_CLASS.test(c)).join(' ');
  return (
    <div className={`erp-form-grid${outer ? ` ${outer}` : ''}`}>
      <div className={`erp-form-tracks${track ? ` ${track}` : ''}`} data-cols={cols < 4 ? cols : undefined}>{children}</div>
    </div>
  );
}

export type FieldSize = 'S' | 'M' | 'L';

export interface FieldProps {
  /** Legacy spelling of the size: short | code | date = S, name = M, long | full = L. */
  readonly width?: 'short' | 'code' | 'date' | 'name' | 'long' | 'full';
  /** T-691: S = one track (money, date, short code), M = two (a name, a long-option select), L = the whole row (notes, photo, a table). */
  readonly size?: FieldSize;
  /** Legacy spelling of the size: wide = M, full = L. */
  readonly span?: 'wide' | 'full';
  /** Marks a control that may share a three-up phone row in a FieldGroup (content of 8 characters or less, or a short button). */
  readonly tiny?: boolean;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  /** WO-36: a long explanation that is always the same, as a (!) after the (?). Short lines; never a rule, error or result. */
  readonly note?: ReactNode;
  readonly className?: string;
  /**
   * T-440: this field's rule. Adds the live helper line OUTSIDE the label (a wrapper `<div>` holds label + line) and, with the
   * control spread from `nativeAttrs(rule)`, its native attributes. No rule = exactly the bare `<label>` it always was.
   */
  readonly rule?: FieldRule;
  /**
   * A field shown only for one choice (a pricing mode) is hidden HERE, never in a wrapper `<div hidden>`: a wrapper is a one-row grid item,
   * so it stops the field being a 3-row subgrid and pushes its neighbour's control a row down. The inputs stay in the DOM (they still submit).
   */
  readonly hidden?: boolean;
  readonly children?: ReactNode;
}

const SIZE_OF_WIDTH: Record<NonNullable<FieldProps['width']>, FieldSize> = { short: 'S', code: 'S', date: 'S', name: 'M', long: 'L', full: 'L' };

type ControlProps = { type?: string; name?: string; inputMode?: string; children?: ReactNode };

function findControl(children: ReactNode): ReactElement<ControlProps> | undefined {
  return Children.toArray(children).find((child): child is ReactElement<ControlProps> => isValidElement<ControlProps>(child)
    && child.props.type !== 'hidden' && !!(child.props.name || child.props.type || child.props.inputMode));
}

/** The longest option text of a select, so a select with a long option is M and never cut (T-589 B7). */
function longestOption(select: ReactElement<ControlProps>): number {
  let longest = 0;
  const visit = (node: ReactNode): void => {
    Children.forEach(node, child => {
      if (!isValidElement<{ children?: ReactNode }>(child)) return;
      if (child.type === 'option') {
        longest = Math.max(longest, Children.toArray(child.props.children).filter(c => typeof c === 'string' || typeof c === 'number').join('').length);
      } else visit(child.props.children);
    });
  };
  visit(select.props.children);
  return longest;
}

function inferredWidth(children: ReactNode): FieldProps['width'] {
  const control = findControl(children);
  if (!control) return undefined;
  const { type, name = '', inputMode } = control.props;
  // T-589 B7: a select grows to its longest option; one with a long option is never S.
  const isSelect = control.type === Select || control.type === 'select';
  if (isSelect && longestOption(control) > 18) return 'name';
  if (/^(date|month|time)$/.test(type ?? '')) return 'date';
  if (/^(baseUnit|purchaseUnit|unit|quantity|creditTermsDays|days|year|month|vatPercent)$/.test(name)) return 'short';
  if (/amount|rate|price|cost|total|fee|balance|limit|deposit|gross|deduction|principal|interest/i.test(name) && !isSelect) return 'code';
  if (/code|reference|invoiceNo/i.test(name) && !isSelect) return 'code';
  if (/kind|vatType|customerGroup/i.test(name) && !isSelect) return 'code';
  if (/description|notes|reason|address/i.test(name)) return 'long';
  if (type === 'number' || inputMode === 'numeric' || inputMode === 'decimal') return 'short';
  return undefined;
}

export function Field({ label, hint, note, span, width, size, tiny, className, rule, hidden, children }: FieldProps) {
  const resolvedWidth = width ?? (span || size ? undefined : inferredWidth(children));
  const resolvedSize: FieldSize = size ?? (span === 'full' ? 'L' : span === 'wide' ? 'M' : resolvedWidth ? SIZE_OF_WIDTH[resolvedWidth] : 'S');
  const outer = `erp-form-field erp-fs-${resolvedSize} min-w-0${resolvedWidth ? ` erp-field-${resolvedWidth}` : ''}${className ? ` ${className}` : ''}`;
  const inner = (
    <>
      {/* T-448: the hint is a (?) beside the label, not a line under it, so neighbouring controls line up.
          T-691: the label is one inline flow, so the (?) follows the last word and never adds a line. */}
      <span className="erp-field-label block text-sm font-medium leading-5 text-ink">
        {label}
        {rule && rule.optional !== true ? <span aria-hidden="true" className="ml-0.5 text-danger">*</span> : null}
        {hint !== undefined && hint !== null && hint !== false && (
          <HelpTip label={typeof label === 'string' ? label : undefined}>{hint}</HelpTip>
        )}
        {note !== undefined && note !== null && note !== false && (
          <SignalTip kind="note" label={typeof label === 'string' ? label : undefined}>{note}</SignalTip>
        )}
      </span>
      <span className="erp-field-control mt-1 block min-w-0">{children}</span>
    </>
  );
  if (!rule) return <label className={`block ${outer}`} data-tiny={tiny ? '' : undefined} hidden={hidden}>{inner}</label>;
  return (
    <div className={outer} data-tiny={tiny ? '' : undefined} hidden={hidden}>
      <label className="block">{inner}</label>
      <FieldCheck rule={rule} />
    </div>
  );
}

/**
 * T-691: related short fields that sit side by side on a PHONE (2 per row, 3 only for tiny controls). From 40rem of form width it is
 * `display: contents`, so its fields are ordinary grid items. Two or three `Field` children; the source order is the visual order.
 */
export function FieldGroup({ children }: { readonly children?: ReactNode }) {
  const count = Children.toArray(children).filter(c => isValidElement(c)).length;
  if (count < 2 || count > 3) throw new Error(`FieldGroup takes 2 or 3 children, got ${count}`);
  return <div className="erp-field-group" data-n={count}>{children}</div>;
}

/** T-448: sibling cards share a row when they fit (auto-fit, 24rem minimum each). */
export function CardGrid({ children, className, min }: { readonly children?: ReactNode; readonly className?: string; readonly min?: 'sm' | 'md' | 'lg' }) {
  const style = min ? ({ '--erp-card-min': min === 'sm' ? '18rem' : min === 'lg' ? '32rem' : '24rem' } as Record<string, string>) : undefined;
  return <div className={`erp-card-grid${className ? ` ${className}` : ''}`} style={style}>{children}</div>;
}

/** A named, visible group that SHARES the form grid's column lines (subgrid); does not introduce a form or alter submission/validation. */
export function FormSection({ title, children, className }: { readonly title: string; readonly children?: ReactNode; readonly className?: string }) {
  return <fieldset className={`erp-form-section${className ? ` ${className}` : ''}`}><legend className="text-sm font-medium text-ink">{title}</legend>{children}</fieldset>;
}

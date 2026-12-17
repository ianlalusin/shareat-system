'use client';
/**
 * EditableRecord - T-384 S3a (Amendment A0, L1-L3, L6, L7), T-389 (DEF-617).
 *
 * An existing record is shown LOCKED (`<fieldset disabled>`, one Edit button). Edit unlocks only this record
 * and shows Save + Cancel. Cancel restores the stored values (form.reset()) and locks it again. Only one
 * record on a page is in edit mode at a time (module-level registry). The record's `version` rides in
 * `hidden` so Save carries it (L6). The server action is passed through unchanged (L7).
 *
 * ONLY UNCONTROLLED FIELDS: Cancel uses form.reset(), which restores uncontrolled fields (defaultValue /
 * defaultChecked / defaultSelected) only. A child holding React state (value + onChange, useState) is NOT
 * restored, so S3b adopters must use uncontrolled fields inside EditableRecord.
 *
 * T-389: after a refused Save the page passes `typed={typedFor(sp, DEF, record.id)}`. The record then starts in edit mode
 * and, before paint, writes the user's typing into the controls by name. The page still draws the STORED values as the
 * defaults, so Cancel and the unsaved-changes test work unchanged. On Save the form also sends `__changed` (the names
 * the user touched) so a refusal carries only those.
 *
 * The behaviour is a plain reducer plus a plain registry so it is unit-tested in node, without jsdom.
 */
import { Fragment, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, type FormEvent, type Ref, type ReactNode } from 'react';
import { ruleInputNames, type FieldRuleSetLike } from '@shareat/domain/field-rules';
import type { TypedView } from '@/lib/keep-typing';
import { CheckContext } from './context';
import { Dialog, type DialogSize } from '@/components/ui/Dialog';
import { DialogActions } from '@/components/ui/DialogActions';
import { ActionIcon } from '@/components/ui/action-icons';
import { CheckSummary } from './CheckSummary';
import { CHECKED_FORM_INITIAL, checkContextValue, checkedFormReducer, onCheckedSubmit, watchFormReset } from './check-state';
import { focusControl, readNamedValues, ruledTarget } from './check-dom';
import { clearErrorMarks, ERROR_MARK_ATTR, markErrorField } from './error-mark';
import { useFormStatus } from 'react-dom';
import { plainNumberEntry } from '@/lib/number-entry';
import { useRuleHost } from './useRuleHost';

export const OTHER_DIRTY_MESSAGE = 'Save or cancel the changes you are making first.';
/** T-389 R3: the typing was too big to keep (lib/flash.ts), so the record stays locked and says why. */
export const TYPED_DROPPED_MESSAGE =
  'What you typed was too long to keep. This shows what is saved. Press Edit and enter your change again.';

export type EditableRecordState = { mode: 'locked' | 'editing'; message: string | null };
export type EditableRecordEvent =
  | { type: 'edit' | 'cancel' | 'saved' | 'otherDirty' }
  /** A fresh typed view arrived for a record that was already on the page (the page re-rendered in place). */
  | { type: 'reopen'; view: TypedView; errorText?: string | null }
  /** Part of the typing could not be put back (a select lost the option): say which fields. */
  | { type: 'notApplied'; names: string[] };

export const EDITABLE_RECORD_INITIAL: EditableRecordState = { mode: 'locked', message: null };

/** T-389: the state a record starts in. `typed` reopens it editing (with the hint, if any); `dropped` keeps it locked with the notice. */
export function editableRecordInitialState(typed?: TypedView | null, errorText?: string | null): EditableRecordState {
  if (!typed) return EDITABLE_RECORD_INITIAL;
  // T-689: the sentence of the refusal shows in the dialog's own alert slot too (the page banner is behind the dialog).
  if (typed.kind === 'typed') return { mode: 'editing', message: [errorText, typed.hint].filter(Boolean).join(' ') || null };
  return { mode: 'locked', message: TYPED_DROPPED_MESSAGE };
}

/** T-389 R3: some typed values had no place to go (the option was retired meanwhile). Never silently dropped. */
export function notAppliedMessage(labels: readonly string[]): string {
  return `Some of what you typed could not be put back: ${labels.join(', ')}. Check those fields.`;
}

export function editableRecordReducer(
  state: EditableRecordState,
  event: EditableRecordEvent,
): EditableRecordState {
  switch (event.type) {
    case 'edit':
      return state.mode === 'editing' ? state : { mode: 'editing', message: null };
    case 'cancel':
    case 'saved':
      return { mode: 'locked', message: null };
    case 'otherDirty':
      return state.mode === 'editing' ? { mode: 'editing', message: OTHER_DIRTY_MESSAGE } : state;
    case 'reopen':
      return editableRecordInitialState(event.view, event.errorText);
    case 'notApplied':
      return state.mode === 'editing' && event.names.length > 0
        ? { mode: 'editing', message: [state.message, notAppliedMessage(event.names)].filter(Boolean).join(' ') }
        : state;
  }
}

export interface EditRegistryEntry {
  id: string;
  isDirty(): boolean;
  close(): void;
  /** Called on the open record that refused another record's Edit, so it can show the sentence. */
  notify?(): void;
}

export interface EditRequestResult {
  allowed: boolean;
  message?: string;
  blockedBy?: string;
}

export function createEditRegistry() {
  const entries = new Map<string, EditRegistryEntry>();
  return {
    register(entry: EditRegistryEntry): () => void {
      entries.set(entry.id, entry);
      return () => {
        if (entries.get(entry.id) === entry) entries.delete(entry.id);
      };
    },
    requestEdit(id: string): EditRequestResult {
      const others = [...entries.values()].filter((e) => e.id !== id);
      const dirty = others.find((e) => e.isDirty());
      if (dirty) {
        dirty.notify?.();
        return { allowed: false, message: OTHER_DIRTY_MESSAGE, blockedBy: dirty.id };
      }
      for (const e of others) e.close();
      return { allowed: true };
    },
  };
}

const registry = createEditRegistry();

/** Compares a select with what form.reset() restores: a single select with no defaultSelected falls back to its first option. */
export function selectIsDirty(
  options: ReadonlyArray<{ selected: boolean; defaultSelected: boolean }>,
  multiple: boolean,
): boolean {
  if (multiple) return options.some((o) => o.selected !== o.defaultSelected);
  const d = options.findIndex((o) => o.defaultSelected);
  const expected = d >= 0 ? d : 0;
  const actual = options.findIndex((o) => o.selected);
  return options.length > 0 && actual !== expected;
}

/**
 * Awaits the action and locks (dispatches saved) ONLY on success; a throw or an error result keeps edit mode.
 * With `changed` (T-389 R5) the action also receives `__changed`, the comma-separated names whose control differs from
 * its default, so a refused save carries only what the user touched. No list at all (no JavaScript) sends no key.
 */
export async function runEditableAction(
  action: (formData: FormData) => unknown,
  formData: FormData,
  dispatch: (event: EditableRecordEvent) => void,
  changed?: readonly string[],
): Promise<void> {
  if (changed !== undefined) formData.set('__changed', changed.join(','));
  const result = (await action(formData)) as { ok?: boolean; error?: unknown } | null | undefined;
  if (result && typeof result === 'object' && (result.ok === false || result.error)) return;
  dispatch({ type: 'saved' });
}

/** A form control as plain data, so what changed and what to apply are testable in node. */
export interface ChangeControl {
  name: string;
  type: string;
  value: string;
  defaultValue?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  multiple?: boolean;
  options?: ReadonlyArray<{ selected: boolean; defaultSelected: boolean }>;
  /** T-570: a number box (`inputMode` decimal/numeric) — compared by its digits, so the app's commas are not an edit. */
  numeric?: boolean;
}

/**
 * The names whose control differs from its rendered default (the same test the one-open-record registry uses).
 * Unique, in order of first appearance; a checkbox or radio group counts once, as changed if any member changed.
 */
export function changedNames(controls: ReadonlyArray<ChangeControl>): string[] {
  const out: string[] = [];
  for (const c of controls) {
    if (!c.name || c.type === 'hidden' || c.type === 'button' || c.type === 'submit') continue;
    let dirty: boolean;
    if (c.type === 'checkbox' || c.type === 'radio') dirty = c.checked !== c.defaultChecked;
    else if (c.type.startsWith('select')) dirty = selectIsDirty(c.options ?? [], c.multiple === true || c.type === 'select-multiple');
    // T-570 — the number boxes group what is typed, so "10,493.75" and "10493.75" are the SAME figure: a comma
    // the app inserted is not an edit the person made. Anything else still compares byte for byte.
    else dirty = c.numeric ? plainNumberEntry(c.value) !== plainNumberEntry(c.defaultValue ?? '') : c.value !== c.defaultValue;
    if (dirty && !out.includes(c.name)) out.push(c.name);
  }
  return out;
}

export interface ApplyControl {
  name: string;
  type: string;
  value: string;
  /** The option values of a select. */
  options?: ReadonlyArray<string>;
}
export type ApplyAssignment = { control: number } & ({ value: string } | { checked: boolean } | { selected: string[] });

/**
 * R3: what to write into the form so it shows the user's typing. `control` indexes `controls`. A name that is not in
 * `fields` keeps its stored value (the user did not change it). A select with no option for the typed value (the
 * account was retired meanwhile) is left alone and reported in `notApplied`.
 */
export function planApply(
  controls: ReadonlyArray<ApplyControl>,
  fields: Record<string, string | string[]>,
): { assignments: ApplyAssignment[]; notApplied: string[] } {
  const assignments: ApplyAssignment[] = [];
  const notApplied: string[] = [];
  for (const [name, raw] of Object.entries(fields)) {
    const values = Array.isArray(raw) ? raw : [raw];
    let position = 0;
    let missed = false;
    controls.forEach((c, i) => {
      if (c.name !== name) return;
      if (c.type === 'checkbox' || c.type === 'radio') {
        assignments.push({ control: i, checked: values.includes(c.value) });
      } else if (c.type === 'select-multiple') {
        const selected = values.filter((v) => c.options === undefined || c.options.includes(v));
        if (selected.length === 0 && values.length > 0) missed = true;
        else assignments.push({ control: i, selected });
      } else if (c.type === 'select-one') {
        const v = values[0] ?? '';
        if (c.options !== undefined && !c.options.includes(v)) missed = true;
        else assignments.push({ control: i, value: v });
      } else {
        assignments.push({ control: i, value: values[position] ?? values[0] ?? '' });
        position += 1;
      }
    });
    if (missed) notApplied.push(name);
  }
  return { assignments, notApplied };
}

type DomControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** The named, user-editable controls of a form (hidden inputs, buttons and files excluded). */
function domControls(form: HTMLFormElement): DomControl[] {
  const out: DomControl[] = [];
  for (const el of Array.from(form.elements)) {
    if (el instanceof HTMLInputElement) {
      if (!el.name || el.type === 'hidden' || el.type === 'button' || el.type === 'submit' || el.type === 'reset' || el.type === 'image' || el.type === 'file') continue;
      out.push(el);
    } else if ((el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) && el.name) out.push(el);
  }
  return out;
}

function changeDescriptor(el: DomControl): ChangeControl {
  if (el instanceof HTMLSelectElement) {
    return { name: el.name, type: el.type, value: el.value, multiple: el.multiple, options: Array.from(el.options) };
  }
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    return { name: el.name, type: el.type, value: el.value, checked: el.checked, defaultChecked: el.defaultChecked };
  }
  const mode = el instanceof HTMLInputElement ? (el.getAttribute('inputmode') ?? '').toLowerCase() : '';
  const numeric = mode === 'decimal' || mode === 'numeric';
  return { name: el.name, type: el.type, value: el.value, defaultValue: el.defaultValue, ...(numeric ? { numeric } : {}) };
}

function formChangedNames(form: HTMLFormElement | null): string[] {
  return form ? changedNames(domControls(form).map(changeDescriptor)) : [];
}

/** Dirty = some control's value differs from its rendered default. */
function formIsDirty(form: HTMLFormElement | null): boolean {
  return formChangedNames(form).length > 0;
}

function fire(el: Element) {
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Writes the typing into the form's controls through the native setters, so a client field listening for input sees it. */
function applyTyped(form: HTMLFormElement, fields: Record<string, string | string[]>): string[] {
  const els = domControls(form);
  const plan = planApply(
    els.map((el) => ({
      name: el.name,
      type: el.type,
      value: el.value,
      ...(el instanceof HTMLSelectElement ? { options: Array.from(el.options).map((o) => o.value) } : {}),
    })),
    fields,
  );
  for (const a of plan.assignments) {
    const el = els[a.control];
    if (!el) continue;
    if ('checked' in a && el instanceof HTMLInputElement) {
      // React's checkbox/radio onChange listens to `click`, not `change`, and a click TOGGLES: click only when the
      // state differs, and never set `checked` first (DEF-633).
      if (el.checked !== a.checked) el.click();
      // A control inside a disabled fieldset ignores clicks: fall back to setting it and firing the events.
      if (el.checked !== a.checked) {
        el.checked = a.checked;
        fire(el);
      }
    } else if ('selected' in a && el instanceof HTMLSelectElement) {
      const want = new Set(a.selected);
      for (const o of Array.from(el.options)) o.selected = want.has(o.value);
      fire(el);
    } else if ('value' in a) {
      const proto =
        el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, a.value);
      else el.value = a.value;
      fire(el);
    }
  }
  // The field labels (else the names) of what could not be put back.
  return plan.notApplied.map((name) => {
    const el = els.find((e) => e.name === name);
    return el?.labels?.[0]?.firstElementChild?.textContent?.trim() || el?.getAttribute('aria-label') || name;
  });
}

/** `useLayoutEffect` warns when a component renders on the server; the effect is browser-only, so use `useEffect` there. */
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** For a form in a modal that refills like a record (the staff page's Edit name and Edit positions). Below the helpers so the source-slicing tests still cut them whole. */
export { applyTyped, formChangedNames };

export interface SummaryRow {
  label: string;
  value: string | null | undefined;
}

export interface EditableRecordProps {
  action: (formData: FormData) => void | Promise<void>;
  /** The record's name, for the Edit button's aria-label ("Edit Gcash"). */
  label: string;
  /** Hidden inputs: id, storeId, version. */
  hidden: Record<string, string>;
  children: ReactNode;
  /** Command buttons shown only in edit mode, each its own form (for example Retire). */
  extra?: ReactNode;
  saveLabel?: 'Save' | 'Save draft';
  /**
   * T-589 B2: what is saved, as label/value rows shown while the record is LOCKED (hidden while editing). Plain text; an
   * empty value reads "Not set". Without it the locked record is just its Edit button, as before.
   */
  summary?: ReadonlyArray<SummaryRow>;
  /** T-508 S2b: when set, the locked record's trigger is ONE text button reading this, instead of the round pencil. */
  editText?: string;
  /** T-631: the locked trigger is a quiet outlined "Edit" (one of many in a list), not the heavy dark button. Same name, same dialog. */
  quiet?: boolean;
  /** The dialog's width: `sm` (28rem) for a record of one or two fields; the default `md` (44rem) suits a longer form. */
  size?: DialogSize;
  /**
   * T-389 / DEF-617: `typedFor(sp, DEF, record.id)`. After a refused Save the record reopens in edit mode holding what
   * the user typed, applied in the browser before paint. The page keeps drawing the STORED values as every
   * `defaultValue`, so Cancel (`form.reset()`) brings them back. A `dropped` view keeps the record locked and says the
   * typing was too long to keep.
   */
  typed: TypedView | null;
  /**
   * T-440: this record's field rules. While EDITING, each `Field rule=` shows its live line and Save is truly `disabled` until
   * every rule passes, with an aria-live line saying what is missing. LOCKED: nothing is checked and nothing changes (row 289).
   */
  rules?: FieldRuleSetLike;
  /**
   * T-689: after a refused save, the id of the control the refusal names (the flash `field`, `sp.field`). With `typed`, the record
   * reopens with that control marked (aria-invalid, red border) and focused; typing in it takes the mark off.
   */
  errorField?: string | undefined;
  /** T-689: the refusal's sentence (`sp.error`), shown in the dialog's alert slot as well as in the page banner. */
  errorText?: string | undefined;
}

export interface EditableRecordViewProps extends EditableRecordProps {
  mode: 'locked' | 'editing';
  message?: string | null;
  /** T-689: the id of the alert line, so a marked control can point at it (aria-describedby). */
  messageId?: string;
  onEdit?: () => void;
  onCancel?: () => void;
  formRef?: Ref<HTMLFormElement>;
  editRef?: Ref<HTMLButtonElement>;
  /** T-440: the delegated input/change and submit handlers of the live checks. */
  onFormInput?: (e: FormEvent<HTMLFormElement>) => void;
  onFormSubmit?: (e: FormEvent<HTMLFormElement>) => void;
}

// Single string literals (no template or `+`): the touch-target census resolves only literal initializers.
// T-448 (Ian: white icon on a red or black round button, name on hover): Save is red, Edit and Cancel are ink.
// T-589 B4a (Ian R1): Save is the form's main action, so it carries its word beside the icon.
const PRIMARY =
  'inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-full px-4 text-sm font-semibold border border-transparent bg-brand text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-40';
const SECONDARY =
  'erp-icon-btn inline-flex h-11 w-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full p-0 text-sm border border-transparent bg-ink text-canvas hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

// T-589 B2 (Ian R1: a main action carries a word): the pencil with "Edit" beside it. The accessible name stays "Edit {label}".
const EDIT_BTN =
  'inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-full border border-transparent bg-ink px-4 text-sm text-canvas hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

const TEXT_BTN =
  'inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-transparent bg-ink px-4 text-sm text-canvas hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

// T-631: the quiet trigger for a record that is one row of a list. Still 44px tall; a hairline outline instead of the ink fill.
const QUIET_BTN =
  'inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-full border border-surface-border bg-transparent px-4 text-sm text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

/** T-589 B2: the saved values, read-only. Two columns from `sm` up; label above value on a phone. */
export function RecordSummary({ rows }: { rows: ReadonlyArray<SummaryRow> }) {
  return (
    <dl className="mb-4 grid grid-cols-1 gap-x-4 gap-y-0.5 text-sm sm:grid-cols-[max-content_1fr] sm:gap-y-1">
      {rows.map((r, i) => {
        const text = r.value?.trim();
        return (
          <Fragment key={`${r.label}-${i}`}>
            <dt className="mt-1 text-neutral-600 sm:mt-0 dark:text-neutral-400">{r.label}</dt>
            <dd className={text ? 'whitespace-pre-line break-words' : 'text-muted italic'}>{text || 'Not set'}</dd>
          </Fragment>
        );
      })}
    </dl>
  );
}

/** The presentational tree: no hooks, so the editing state is reachable in server render tests. */
/** T-663 R9: Save is disabled and says "Saving…" from the moment it is pressed until the action answers (the form's own pending state), so it cannot be pressed twice. */
function RecordSave({ blocked, label }: { blocked: boolean; label: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={PRIMARY} disabled={blocked || pending} aria-busy={pending ? 'true' : undefined} data-check-aware="true">
      <ActionIcon name="save" />
      {pending ? 'Saving…' : label}
    </button>
  );
}

export function EditableRecordView({
  mode,
  message,
  messageId,
  onEdit,
  onCancel,
  formRef,
  editRef,
  onFormInput,
  onFormSubmit,
  action,
  label,
  hidden,
  children,
  extra,
  editText,
  quiet,
  size,
  summary,
  saveLabel = 'Save',
}: EditableRecordViewProps) {
  const editing = mode === 'editing';
  // T-440: a failing rule makes Save truly disabled. LOCKED never reads the context, whatever it says.
  const check = useContext(CheckContext);
  const blocked = editing && check?.blocked === true;
  // T-448 (Ian: "dont expose the input box that is disabled"): locked shows only the Edit button; the form lives in the
  // shared Dialog, always mounted (closed while locked) so reset, refs, the typed-view replay and the registry work unchanged.
  // Esc, the close button and a backdrop click all go through onCancel (reset + lock).
  return (
    <>
      {!editing && summary && summary.length > 0 ? <RecordSummary rows={summary} /> : null}
      <span className="inline-flex flex-wrap items-center gap-2">
        {/* While editing the modal covers the page; the Edit button returns (and takes focus back) on close. */}
        {editing ? null : (
          editText ? (
            <button type="button" ref={editRef} className={TEXT_BTN} aria-haspopup="dialog" onClick={onEdit}>
              {editText}
            </button>
          ) : (
            <button type="button" ref={editRef} className={quiet ? QUIET_BTN : EDIT_BTN} aria-label={`Edit ${label}`} aria-haspopup="dialog" onClick={onEdit}>
              <ActionIcon name="edit" />
              <span aria-hidden="true">Edit</span>
            </button>
          )
        )}
        {!editing && message ? (
          <span role="alert" className="text-sm text-danger">
            {message}
          </span>
        ) : null}
      </span>
      <Dialog open={editing} onClose={() => onCancel?.()} title={`Edit ${label}`} size={size} footer={editing && extra ? extra : undefined}>
        <form action={action} ref={formRef} onInput={onFormInput} onChange={onFormInput} onSubmit={onFormSubmit}>
          {Object.entries(hidden).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <fieldset disabled={!editing} className="erp-record-fields min-w-0">
            {children}
          </fieldset>
          {/* Locked renders no submit at all (a closed dialog's Save must not be reachable by an implicit submit). */}
          {editing ? (
            <DialogActions>
              <CheckSummary active={check?.active === true} summary={check?.summary ?? null} className="w-full text-left" />
              <RecordSave blocked={blocked} label={saveLabel} />
              <button type="button" className={SECONDARY} onClick={onCancel} aria-label="Cancel" data-tip="Cancel">
                <ActionIcon name="close" />
              </button>
              {message ? (
                <span role="alert" id={messageId} className="text-sm text-danger">
                  {message}
                </span>
              ) : null}
            </DialogActions>
          ) : null}
        </form>
      </Dialog>
    </>
  );
}

export function EditableRecord(props: EditableRecordProps) {
  const { rules } = props;
  const [state, dispatch] = useReducer(editableRecordReducer, props.typed, (t) => editableRecordInitialState(t, props.errorText));
  const [checks, checkDispatch] = useReducer(checkedFormReducer, CHECKED_FORM_INITIAL);
  const formRef = useRef<HTMLFormElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const seenView = useRef<string | null | undefined>(undefined);
  const id = useId();
  const messageId = `${id}-message`;
  const editing = state.mode === 'editing';
  const editingRef = useRef(editing);
  const names = useMemo(() => new Set(rules ? ruleInputNames(rules) : []), [rules]);
  const host = useRuleHost(formRef, checkDispatch);
  const ctx = useMemo(
    () => (rules ? { ...checkContextValue(rules, checks), setVerdict: host.setVerdict, track: host.track } : null),
    [rules, checks, host.setVerdict, host.track],
  );

  // T-440: while EDITING read the form's values and check them; LOCKED switches the checks off. Declared BEFORE the typed-view
  // effect so that effect's input events (a T-389 reopen) land after this read and are checked too.
  const reread = useCallback(() => {
    const form = formRef.current;
    if (rules && form && editingRef.current) checkDispatch({ type: 'read', values: readNamedValues(form, [...names, ...host.watchedNames()]) });
  }, [rules, names, host.watchedNames]);
  useIsomorphicLayoutEffect(() => {
    editingRef.current = editing;
    if (!rules) return;
    if (editing) reread();
    else checkDispatch({ type: 'off' });
  }, [editing, rules, reread]);
  // `reset` covers Cancel, the registry's close() and a bare form.reset(); none of them fires `input`.
  useEffect(() => {
    const form = formRef.current;
    return rules && form ? watchFormReset(form, reread) : undefined;
  }, [rules, reread]);

  // R3: put the typing into the controls before paint. The first view is already in the initial state. A LATER, different
  // view (the page re-rendered in place instead of remounting) also reopens or relocks the record.
  useIsomorphicLayoutEffect(() => {
    const view = props.typed ?? null;
    const key = view ? JSON.stringify(view) : null;
    const first = seenView.current === undefined;
    if (key === seenView.current) return;
    seenView.current = key;
    if (!view) return;
    if (!first) dispatch({ type: 'reopen', view, errorText: props.errorText ?? null });
    if (view.kind === 'typed' && formRef.current) {
      const labels = applyTyped(formRef.current, view.fields);
      if (labels.length > 0) dispatch({ type: 'notApplied', names: labels });
      // T-689: mark the control the refusal names. Focus follows in the effect below (it runs after the dialog opens).
      if (props.errorField) markErrorField(formRef.current, props.errorField, messageId);
    }
  }, [props.typed]);

  // T-689: typing in the marked control, Cancel and the registry closing the record all take the mark off.
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const unmark = (e: Event) => {
      if (e.type === 'reset') clearErrorMarks(form);
      else if (e.target instanceof Element && e.target.getAttribute(ERROR_MARK_ATTR) === 'true') clearErrorMarks(form);
    };
    form.addEventListener('input', unmark);
    form.addEventListener('change', unmark);
    form.addEventListener('reset', unmark);
    return () => {
      form.removeEventListener('input', unmark);
      form.removeEventListener('change', unmark);
      form.removeEventListener('reset', unmark);
    };
  }, []);

  useEffect(() => {
    if (!editing) return;
    return registry.register({
      id,
      isDirty: () => formIsDirty(formRef.current),
      close: () => {
        formRef.current?.reset();
        dispatch({ type: 'cancel' });
      },
      notify: () => dispatch({ type: 'otherDirty' }),
    });
  }, [editing, id]);

  useEffect(() => {
    if (editing) {
      // T-689: a refusal names a control: focus that one, not the first.
      (formRef.current?.querySelector<HTMLElement>(`[${ERROR_MARK_ATTR}="true"]`) ?? formRef.current?.querySelector<HTMLElement>('input:not([type=hidden]), select, textarea'))?.focus();
    } else if (wasEditing.current) {
      editRef.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing]);

  const view = (
    <EditableRecordView
      {...props}
      mode={state.mode}
      message={state.message}
      messageId={messageId}
      formRef={formRef}
      editRef={editRef}
      action={(fd: FormData) => runEditableAction(props.action, fd, dispatch, formChangedNames(formRef.current))}
      onEdit={() => {
        if (registry.requestEdit(id).allowed) dispatch({ type: 'edit' });
      }}
      onCancel={() => {
        formRef.current?.reset();
        dispatch({ type: 'cancel' });
      }}
      onFormInput={
        rules
          ? (e) => {
              const hit = ruledTarget(e.target, new Set([...names, ...host.watchedNames()]));
              if (hit) checkDispatch({ type: 'input', name: hit.name, value: hit.value });
            }
          : undefined
      }
      onFormSubmit={
        ctx
          ? (e) =>
              void onCheckedSubmit(e, ctx, {
                touch: (n) => checkDispatch({ type: 'touch', names: n }),
                focus: (n) => focusControl(formRef.current, n),
              })
          : undefined
      }
    />
  );
  return ctx ? <CheckContext.Provider value={ctx}>{view}</CheckContext.Provider> : view;
}

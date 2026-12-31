// @vitest-environment happy-dom
/**
 * T-689 S1 - the shared pieces of "one Edit button per record" (spec tests 7, 8 and 9) and the rules that hold them together.
 *
 *  7. EditableRecord marks and focuses the control named by `errorField`; ChipListField: Cancel restores the stored names, a staged
 *     remove deletes nothing until Save, reopening after a refusal restores the chips and the typed draft.
 *  8. Layout: the dialog scrolls inside, Save and Cancel stay in view, every control is 44px, groups are spaced 16 / 32, nothing
 *     scrolls sideways. (Class-level: the browser screenshots in C:/shareat/t689-*.png are the visual proof.)
 *  9. Guard: items/[id]/page.tsx holds ONE item-record <EditableRecord> (store rows and price excluded) and imports none of the
 *     per-block actions.
 *
 * Each test names its mutant.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { mergeFieldRules, ITEMS_RENAME_RULES, ITEMS_UNIT_RULES, rulesOf } from '@shareat/domain/field-rules';
import { clearErrorMarks, ERROR_MARK_ATTR, markErrorField, type MarkableControl } from '../src/components/forms/error-mark';
import { chipListReducer, chipText, initialChipList } from '../src/components/forms/chip-list';
import { editableRecordInitialState, editableRecordReducer } from '../src/components/forms/EditableRecord';
import { ChipListField } from '../src/components/forms/ChipListField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const src = (...p: string[]) => readFileSync(join(__dirname, '..', 'src', ...p), 'utf8');

/** A control with the three attribute calls the marker uses. */
function fake(id: string, attrs: Record<string, string> = {}): MarkableControl & { attrs: Record<string, string> } {
  const a = { ...attrs };
  return { id, attrs: a, setAttribute: (k, v) => void (a[k] = v), removeAttribute: (k) => void delete a[k], getAttribute: (k) => a[k] ?? null };
}

describe('T7 - the control a refusal names is marked', () => {
  it('marks the control by id (aria-invalid, mark attribute, describedby) and returns it for focus. Mutant: marks the wrong or no control', () => {
    const name = fake('item-name');
    const code = fake('item-code');
    const hit = markErrorField({ elements: [name, code] }, 'item-name', 'msg-1');
    expect(hit).toBe(name);
    expect(name.attrs).toMatchObject({ 'aria-invalid': 'true', [ERROR_MARK_ATTR]: 'true', 'aria-describedby': 'msg-1' });
    expect(code.attrs['aria-invalid']).toBeUndefined();
  });

  it('an unknown id marks nothing and returns null (the page still shows the sentence). Mutant: throws, or marks the first control', () => {
    const a = fake('a');
    expect(markErrorField({ elements: [a] }, 'nope')).toBeNull();
    expect(a.attrs['aria-invalid']).toBeUndefined();
  });

  it('a second mark moves the first; clear removes only OUR marks. Mutant: clear strips a control that was invalid for its own reasons', () => {
    const own = fake('own', { 'aria-invalid': 'true' });
    const x = fake('x');
    const y = fake('y');
    markErrorField({ elements: [own, x, y] }, 'x');
    markErrorField({ elements: [own, x, y] }, 'y');
    expect(x.attrs['aria-invalid']).toBeUndefined();
    expect(y.attrs['aria-invalid']).toBe('true');
    clearErrorMarks({ elements: [own, x, y] });
    expect(y.attrs['aria-invalid']).toBeUndefined();
    expect(own.attrs['aria-invalid'], 'its own invalid state is untouched').toBe('true');
  });

  it('EditableRecord wires it: marks after the typed values are applied, focuses the marked control, un-marks on typing and on reset. Mutant: the mark or the focus is dropped from EditableRecord', () => {
    const s = src('components', 'forms', 'EditableRecord.tsx');
    expect(s).toMatch(/applyTyped\(formRef\.current, view\.fields\);[\s\S]{0,400}markErrorField\(formRef\.current, props\.errorField, messageId\)/);
    expect(s).toMatch(/querySelector<HTMLElement>\(`\[\$\{ERROR_MARK_ATTR\}="true"\]`\)/);
    expect(s).toMatch(/addEventListener\('input', unmark\)/);
    expect(s).toMatch(/addEventListener\('reset', unmark\)/);
  });

  it('the refusal sentence shows in the dialog alert slot: typed + errorText opens EDITING with the sentence; no errorText is unchanged. Mutant: errorText ignored', () => {
    const typed = { kind: 'typed', fields: {} } as const;
    expect(editableRecordInitialState(typed, 'That name is taken.')).toEqual({ mode: 'editing', message: 'That name is taken.' });
    expect(editableRecordInitialState(typed)).toEqual({ mode: 'editing', message: null });
    expect(editableRecordInitialState({ kind: 'dropped' }, 'x').mode).toBe('locked');
    expect(editableRecordReducer({ mode: 'locked', message: null }, { type: 'reopen', view: typed, errorText: 'Again.' })).toEqual({ mode: 'editing', message: 'Again.' });
  });
});

describe('T7 - ChipListField', () => {
  const stored = [{ id: 'a1', text: 'chili' }, { id: 'a2', text: 'sili' }];

  it('reducer: remove only stages (the stored list is untouched); add trims and skips blanks and duplicates (case-blind); reset goes back to STORED. Mutant: remove edits the stored list; reset keeps staged adds', () => {
    let s = initialChipList(stored);
    s = chipListReducer(s, { type: 'remove', id: 'a1' });
    expect(s.keep.map((c) => c.text)).toEqual(['sili']);
    expect(stored).toHaveLength(2);
    s = chipListReducer(s, { type: 'add', text: '  siling   pula ' });
    s = chipListReducer(s, { type: 'add', text: 'SILI' }); // already there
    s = chipListReducer(s, { type: 'add', text: '   ' });
    expect(s.added).toEqual(['siling pula']);
    expect(chipListReducer(s, { type: 'reset', stored })).toEqual({ keep: stored, added: [] });
    expect(chipText('  a   b ')).toBe('a b');
  });

  it('initial state after a refusal restores what was on screen; an id that no longer exists is not shown. Mutant: the stored list wins over the restored one', () => {
    const s = initialChipList(stored, ['a2', 'gone'], [' new one ']);
    expect(s.keep.map((c) => c.id)).toEqual(['a2']);
    expect(s.added).toEqual(['new one']);
  });

  let root: Root | null = null;
  let host: HTMLElement | null = null;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null;
  });
  async function mount(props: Partial<Parameters<typeof ChipListField>[0]> = {}) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(h('form', null, h(ChipListField, { name: 'alias', inputId: 'item-alias-draft', label: 'Other names', stored, ...props })));
    });
    return host.querySelector('form')!;
  }
  const hidden = (form: HTMLFormElement, n: string) => [...form.querySelectorAll<HTMLInputElement>(`input[name="${n}"]`)].map((i) => i.value);

  it('the form carries Sent, Keep and Add; removing a chip only drops it from Keep until Save; Cancel (reset) brings it back. Mutant: the reset listener is missing, or removal is immediate', async () => {
    const form = await mount();
    expect(hidden(form, 'aliasSent')).toEqual(['1']);
    expect(hidden(form, 'aliasKeep')).toEqual(['a1', 'a2']);
    await act(async () => form.querySelector<HTMLButtonElement>('button[aria-label="Remove chili"]')!.click());
    expect(hidden(form, 'aliasKeep')).toEqual(['a2']);
    const draft = form.querySelector<HTMLInputElement>('#item-alias-draft')!;
    await act(async () => {
      draft.value = 'siling pula';
      draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(hidden(form, 'aliasAdd')).toEqual(['siling pula']);
    expect(draft.value, 'the draft box empties after it becomes a chip').toBe('');
    await act(async () => void form.reset());
    expect(hidden(form, 'aliasKeep')).toEqual(['a1', 'a2']);
    expect(hidden(form, 'aliasAdd')).toEqual([]);
  });

  it('Enter in the draft box adds a chip and does NOT submit the record. Mutant: preventDefault dropped (Enter saves the whole item)', async () => {
    const form = await mount();
    let submitted = false;
    form.addEventListener('submit', (e) => {
      submitted = true;
      e.preventDefault();
    });
    const draft = form.querySelector<HTMLInputElement>('#item-alias-draft')!;
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => {
      draft.value = 'x';
      draft.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(true);
    expect(submitted).toBe(false);
  });

  it('reopening after a refusal restores the chips from restoredKeep / restoredAdd. Mutant: the props are ignored', async () => {
    const form = await mount({ restoredKeep: ['a2'], restoredAdd: ['fresh'] });
    expect(hidden(form, 'aliasKeep')).toEqual(['a2']);
    expect(hidden(form, 'aliasAdd')).toEqual(['fresh']);
  });

  it('every control is 44px: chip remove, Add, and the draft box. Mutant: a control shrinks below min-h-11', () => {
    const s = src('components', 'forms', 'ChipListField.tsx');
    for (const name of ['CHIP', 'CHIP_X', 'DRAFT', 'ADD_BTN']) {
      expect(new RegExp(`const ${name} =\\s*'[^']*min-h-11`).test(s), `${name} is min-h-11`).toBe(true);
    }
    expect(s).toMatch(/const CHIP_X =\s*'[^']*h-11 w-11/);
  });
});

describe('T7 - merged rules', () => {
  it('mergeFieldRules holds both sets under their own names; a name used twice is refused. Mutant: a later set silently replaces an earlier rule', () => {
    const m = mergeFieldRules('items.editItem', ITEMS_RENAME_RULES, ITEMS_UNIT_RULES);
    expect(rulesOf(m).map((r) => r.name)).toEqual(['name', 'code', 'baseUnit']);
    expect(mergeFieldRules('x').form).toBe('x');
    expect(() => mergeFieldRules('dup', ITEMS_RENAME_RULES, ITEMS_RENAME_RULES)).toThrow(/in two sets/);
  });

  it('a manager (no name, no unit) gets an EMPTY merged set, so no absent field blocks Save. Mutant: the page always includes the name rules', () => {
    const page = src('app', 'items', '[id]', 'page.tsx');
    expect(page).toMatch(/mergeFieldRules\('items\.editItem', \.\.\.\(may\.name \? \[ITEMS_RENAME_RULES\] : \[\]\), \.\.\.\(may\.unit \? \[ITEMS_UNIT_RULES\] : \[\]\), \.\.\.\(may\.pack \? \[ITEMS_PACK_RULES\] : \[\]\)\)/);
    expect(rulesOf(mergeFieldRules('items.editItem'))).toEqual([]);
  });
});

describe('T8 - layout of the one form', () => {
  const page = src('app', 'items', '[id]', 'page.tsx');

  it('groups are spaced 32 between and a hairline between; fields 16; two columns only from the grid\'s own width (one at 390). Mutant: the spacing or the hairline is dropped', () => {
    expect(page).toMatch(/space-y-8 \[&>section\+section\]:border-t \[&>section\+section\]:border-surface-border \[&>section\+section\]:pt-8/);
    expect(page.match(/<section aria-labelledby="edit-/g)?.length).toBe(5);
    expect(page.match(/className="space-y-4"/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(page).toMatch(/<FormGrid layout="grid">/); // auto-fit minmax(14rem): one column at 390
  });

  it('the Edit button wraps under the name on a phone and goes full width; the dialog (shared) scrolls inside with Save and Cancel pinned. Mutant: the wrapper loses max-sm width', () => {
    expect(page).toMatch(/flex flex-wrap items-start justify-between gap-4/);
    // Only the TRIGGER goes full width: the selector is span > button, never every button under the wrapper (the dialog's own buttons live deeper).
    expect(page).toContain('max-sm:w-full max-sm:[&>span]:flex max-sm:[&>span>button]:w-full');
    expect(page).not.toContain('max-sm:[&_button]:w-full');
    const dialog = src('components', 'ui', 'Dialog.tsx');
    expect(dialog).toMatch(/overflow-y-auto/);
    expect(src('components', 'ui', 'DialogActions.tsx')).toContain('data-dialog-actions');
    const css = src('app', 'globals.css');
    const at = css.indexOf('.erp-dialog-body [data-dialog-actions] {');
    expect(at).toBeGreaterThan(-1);
    expect(css.slice(at, css.indexOf('}', at))).toContain('position: sticky');
  });

  it('no fixed pixel width and no horizontal scroll in the form. Mutant: a w-[NNNpx] or min-w-[NNNpx] is added to the new controls', () => {
    const head = page.slice(page.indexOf('<EditableRecord'), page.indexOf('<FlashBanner'));
    expect(head).not.toMatch(/\bw-\[\d+px\]|\bmin-w-\[\d+px\]/);
    expect(head).not.toMatch(/overflow-x/);
  });
});

describe('T9 - one item-record EditableRecord on the page', () => {
  const page = src('app', 'items', '[id]', 'page.tsx');

  it('exactly one <EditableRecord action={saveItemAction}> and it is the only record that is not a store row. Mutant: a second item EditableRecord returns', () => {
    const records = [...page.matchAll(/<EditableRecord\b[\s\S]*?action=\{(\w+)\}/g)].map((m) => m[1]);
    expect(records.filter((a) => a === 'saveItemAction')).toHaveLength(1);
    expect(records.filter((a) => a !== 'saveItemAction')).toEqual(['setStoreSellabilityAction']);
  });

  it('none of the deleted per-block actions is imported or called, here or in actions.ts. Mutant: one is brought back', () => {
    const actions = src('app', 'items', 'actions.ts');
    for (const gone of ['updateItemFlagsAction', 'renameItemAction', 'changeItemUnitAction', 'setItemVariantOfAction', 'setItemExpenseCategoryAction', 'addItemAliasAction', 'removeItemAliasAction', 'setItemPricingAction']) {
      expect(page, gone).not.toContain(gone);
      expect(actions, gone).not.toMatch(new RegExp(`export async function ${gone}\\b`));
    }
    for (const kept of ['setStoreSellabilityAction', 'clearStoreSellabilityAction', 'setItemStatusAction']) {
      expect(actions, kept).toMatch(new RegExp(`export async function ${kept}\\b`));
    }
  });

  it('Change on a store with no exception reads "Set for this store". Mutant: the old word returns', () => {
    expect(page).toContain('action="Set for this store"');
    expect(page).not.toContain('action="Change"');
  });

  it('the per-block anchors are retired (the page keeps scroll, T-684). Mutant: an anchor is brought back', () => {
    const actions = src('app', 'items', 'actions.ts');
    expect(actions).not.toMatch(/anchor: '(category|aliases|variation)'/);
    expect(page).not.toMatch(/id="(category|aliases|variation)"/);
  });
});

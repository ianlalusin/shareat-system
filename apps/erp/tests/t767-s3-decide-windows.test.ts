/**
 * T-767 S3 (Ian, 20 Dec 2026): a row that waits for a decision shows its read-only data and ONE control, a "Decide" button. The inline fields and
 * buttons moved, unchanged, into the window it opens (a FormModal). A refused decision reopens that row's window with what was typed.
 *
 * Source scans over the three pages (the same read-the-source style as t767-row-actions-cap), plus the typed-slot round trip that makes the reopen work.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { keepTyping, typedFor } from '../src/lib/keep-typing';
import { ITEM_REQUEST_DECISION as ITEMS_DECISION } from '../src/app/items/typed-forms';
import { DISCREPANCY_DECISION } from '../src/app/commissary/discrepancies/typed-forms';
import { ITEM_REQUEST_DECISION as MENU_DECISION } from '../src/app/menu/requests/typed-forms';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
const read = (rel: string) => readFileSync(join(app, rel), 'utf8');

/** The Decide FormModal (its attributes and everything it holds), and the page with that window cut out. */
function decideWindow(src: string): { window: string; without: string } {
  const at = src.indexOf('trigger="Decide"');
  expect(at, 'a FormModal with trigger="Decide"').toBeGreaterThan(0);
  const start = src.lastIndexOf('<FormModal', at);
  const tokens = /<FormModal\b|<\/FormModal>/g;
  tokens.lastIndex = start;
  let depth = 0;
  for (let t = tokens.exec(src); t; t = tokens.exec(src)) {
    depth += t[0].startsWith('</') ? -1 : 1;
    if (depth === 0) {
      const end = t.index + t[0].length;
      return { window: src.slice(start, end), without: src.slice(0, start) + src.slice(end) };
    }
  }
  throw new Error('unbalanced FormModal');
}

/** The table that holds the decision rows, from its label to its closing tag. */
function tableOf(src: string, label: string): string {
  const from = src.indexOf(`label="${label}"`);
  expect(from, `<Table label="${label}">`).toBeGreaterThan(0);
  return src.slice(from, src.indexOf('</Table>', from));
}

const CONTROLS = /<(Button|SubmitButton|ConfirmDestructive|Switch|SwitchField|Select|Input|Textarea|InlineCell|RowSwitch|EditableRecord|button|select|textarea|input)\b([^>]*)/g;
const rowControls = (table: string): string[] =>
  [...table.matchAll(CONTROLS)].filter((m) => !/\btype="(hidden|checkbox)"/.test(m[2] ?? '')).map((m) => m[1]!);

interface Case {
  readonly name: string;
  readonly file: string;
  readonly table: string;
  /** Actions the window's forms submit, in order (primary first, destructive last). */
  readonly actions: readonly string[];
  /** The submit buttons' words, in the same order they sit in the window. */
  readonly buttons: readonly string[];
  /** Field names (or the rule key that names them) the window still holds. */
  readonly fields: readonly (string | RegExp)[];
  readonly typed: string;
}

const CASES: readonly Case[] = [
  {
    name: 'items waiting for an admin',
    file: 'items/page.tsx',
    table: 'Items waiting for an admin',
    actions: ['approveItemRequestAction', 'rejectItemRequestAction'],
    buttons: ['Approve', 'Reject'],
    fields: [/RULES\.baseUnit/, 'expenseCategoryId', 'SubcategorySelect', 'variantOfItemId', /RULES\.code/, 'isPurchasable', 'sellableRetail', 'sellableWholesale', 'requestId', /RULES\.note/],
    typed: 'ITEM_REQUEST_DECISION',
  },
  {
    name: 'transit discrepancies',
    file: 'commissary/discrepancies/page.tsx',
    table: 'Transit discrepancies',
    actions: ['resolveDiscrepancyAction', 'deferDiscrepancyAction'],
    buttons: ['Decide', 'Defer'],
    fields: ['disposition', 'chargePersonId', 'note', /RULES\.deferredTo/, 'name="id"', 'name="storeId"', 'name="resolvedOn"'],
    typed: 'DISCREPANCY_DECISION',
  },
  {
    name: 'menu requests waiting for a decision',
    file: 'menu/requests/page.tsx',
    table: 'Item requests waiting for a decision',
    actions: ['approveItemRequestAction', 'markItemRequestDuplicateAction', 'rejectItemRequestAction'],
    buttons: ['Approve', 'Mark duplicate', 'Reject'],
    fields: ['categoryId', 'itemId', /RULES\.note/, 'name="id"'],
    typed: 'ITEM_REQUEST_DECISION',
  },
];

describe.each(CASES)('T-767 S3: $name', (c) => {
  const src = read(c.file);
  const { window, without } = decideWindow(src);
  const table = tableOf(without, c.table);

  it('the row shows no control of its own: the Decide window is its one control', () => {
    expect(rowControls(table)).toEqual([]);
    expect(src.match(/trigger="Decide"/g)).toHaveLength(1);
  });

  it('the trigger is named for its row, a secondary 1-word button', () => {
    expect(window).toMatch(/triggerLabel=\{`Decide: \$\{[^}]+\}[^`]*`\}/);
    expect(window).toMatch(/title=\{`Decide: /);
    expect(window).toContain('triggerVariant="secondary"');
    expect(window).toContain('triggerIcon={null}');
  });

  it('the window holds the original forms (same actions, in order) and their buttons', () => {
    const at = c.actions.map((a) => window.indexOf(`action={${a}}`));
    expect(at.every((i) => i > 0), `actions ${c.actions.join(', ')}`).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const words = c.buttons.map((b) => window.search(new RegExp(`<SubmitButton[^>]*>\\s*${b}\\s*</SubmitButton>`)));
    expect(words.every((i) => i > 0), `buttons ${c.buttons.join(', ')}`).toBe(true);
    expect(words).toEqual([...words].sort((a, b) => a - b));
  });

  it('the window holds the original fields', () => {
    for (const f of c.fields) {
      const found = typeof f === 'string' ? window.includes(f.includes('=') ? f : `name="${f}"`) || window.includes(f) : f.test(window);
      expect(found, String(f)).toBe(true);
    }
  });

  it('every form in the window ends with its DialogActions band (T-548 frame)', () => {
    const forms = [...window.matchAll(/<\/(form|CheckedForm)>/g)];
    const bands = [...window.matchAll(/<\/DialogActions>\s*<\/(form|CheckedForm)>/g)];
    expect(forms.length).toBe(c.actions.length);
    expect(bands).toHaveLength(forms.length);
  });

  it('a refused decision reopens this row: the window opens on the row\'s own typed slot', () => {
    expect(window).toMatch(/defaultOpen=\{(typed|decided) !== null\}/);
    expect(src).toMatch(new RegExp(`typedFor\\(sp, ${c.typed}, \\w+\\.id, actor\\.personId\\)`));
  });
});

describe('T-767 S3: the refusal comes back with the row id and the typed values', () => {
  const fd = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };
  const cases: { def: typeof ITEMS_DECISION; record: string; sent: Record<string, string>; typed: Record<string, string> }[] = [
    { def: ITEMS_DECISION, record: 'req-1', sent: { requestId: 'req-1', baseUnit: 'kg', expenseCategoryId: 'c1', code: 'ABCD-001' }, typed: { baseUnit: 'kg', code: 'ABCD-001' } },
    { def: ITEMS_DECISION, record: 'req-1', sent: { requestId: 'req-1', note: 'Already on the menu' }, typed: { note: 'Already on the menu' } },
    { def: DISCREPANCY_DECISION, record: 'd1', sent: { id: 'd1', storeId: 's1', resolvedOn: '2026-12-20', disposition: 'charge', chargePersonId: 'p1', note: 'Dropped in transit' }, typed: { disposition: 'charge', chargePersonId: 'p1', note: 'Dropped in transit' } },
    { def: DISCREPANCY_DECISION, record: 'd1', sent: { id: 'd1', storeId: 's1', deferredTo: '2026-12-24' }, typed: { deferredTo: '2026-12-24' } },
    { def: MENU_DECISION, record: 'r1', sent: { id: 'r1', categoryId: 'cat1' }, typed: { categoryId: 'cat1' } },
    { def: MENU_DECISION, record: 'r1', sent: { id: 'r1', itemId: 'i9' }, typed: { itemId: 'i9' } },
    { def: MENU_DECISION, record: 'r1', sent: { id: 'r1', note: 'Not on our menu' }, typed: { note: 'Not on our menu' } },
  ];
  it.each(cases)('$def.form: $sent', ({ def, record, sent, typed }) => {
    const slot = keepTyping(fd(sent), def, record, { actorId: 'me' });
    expect(slot, 'a refusal always has a slot, so the window can reopen').toBeDefined();
    expect(slot?.record).toBe(record);
    expect(slot?.fields).toMatchObject(typed);
    // the page, for the same person and the same row, sees it; another row or another person does not
    const view = typedFor({ typed: slot }, def, record, 'me');
    expect(view?.kind).toBe('typed');
    expect(typedFor({ typed: slot }, def, 'another-row', 'me')).toBeNull();
    expect(typedFor({ typed: slot }, def, record, 'someone-else')).toBeNull();
  });
  it('a decision form that sent only the row id still reopens its window', () => {
    for (const [def, record, name] of [[ITEMS_DECISION, 'req-1', 'requestId'], [DISCREPANCY_DECISION, 'd1', 'id'], [MENU_DECISION, 'r1', 'id']] as const) {
      expect(keepTyping(fd({ [name]: record }), def, record, { actorId: 'me' })?.fields).toEqual({ [name]: record });
    }
  });
});

describe('T-767 S3: the actions only add the typed slot to their refusal', () => {
  const grab = (file: string, name: string) => {
    const s = read(file);
    const at = s.indexOf(`export async function ${name}`);
    return s.slice(at, s.indexOf('\n}\n', at));
  };
  it.each([
    ['items/actions.ts', 'approveItemRequestAction'],
    ['items/actions.ts', 'rejectItemRequestAction'],
    ['commissary/discrepancies/actions.ts', 'resolveDiscrepancyAction'],
    ['commissary/discrepancies/actions.ts', 'deferDiscrepancyAction'],
    ['menu/requests/actions.ts', 'approveItemRequestAction'],
    ['menu/requests/actions.ts', 'markItemRequestDuplicateAction'],
    ['menu/requests/actions.ts', 'rejectItemRequestAction'],
  ])('%s %s: every error redirect carries `typed`', (file, name) => {
    const body = grab(file, name);
    const errors = [...body.matchAll(/redirectWithFlash\([^\n]*\{ error:[^\n]*/g)].map((m) => m[0]);
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect(e, e).toMatch(/typed:\s*(keepTyping|typedFrom|decisionTyping)\(/);
  });
});

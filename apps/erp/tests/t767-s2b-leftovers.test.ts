/**
 * T-767 S2b (Ian, 20 Dec 2026): the last three rows that held more than 3 controls get ONE window, like S3's Decide rows.
 *   - attendance/leave: a leave request waiting for a decision -> "Decide" (Approve, the certificate, Reject)
 *   - reports/dual-run/[store]/[week]: a compare line's disposition form -> "Decide"
 *   - trade/returns: a returnable line's "Record a return" row -> "Return"
 * The fields and buttons moved, unchanged, into a FormModal. A refused save reopens that row's window with what was typed (the typed slot S3 introduced).
 * (The prices item grid and the expense-categories scan are covered in t767-row-actions-cap.test.ts.)
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { keepTyping, typedFor } from '../src/lib/keep-typing';
import { LEAVE_DECISION, LEAVE_VOID } from '../src/app/attendance/leave/typed-forms';
import { DUAL_RUN_DISPOSITION, dispositionRecord } from '../src/app/reports/dual-run/typed-forms';
import { RETURN_RECORD } from '../src/app/trade/returns/typed-forms';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
const read = (rel: string) => readFileSync(join(app, rel), 'utf8').replace(/\r\n/g, '\n');

/** The FormModal with this trigger (its attributes and everything it holds), and the page with that window cut out. */
function windowOf(src: string, trigger: string): { window: string; without: string } {
  const at = src.indexOf(`trigger="${trigger}"`);
  expect(at, `a FormModal with trigger="${trigger}"`).toBeGreaterThan(0);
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

const CONTROLS = /<(Button|SubmitButton|ConfirmDestructive|Switch|SwitchField|Select|Input|Textarea|InlineCell|RowSwitch|EditableRecord|FormModal|button|select|textarea|input)\b([^>]*)/g;
/** Every control tag in `text` (hidden inputs and row-select checkboxes are not controls). */
const controlsIn = (text: string): string[] => [...text.matchAll(CONTROLS)].filter((m) => !/\btype="(hidden|checkbox)"/.test(m[2] ?? '')).map((m) => m[1]!);
const between = (src: string, from: string, to: string): string => {
  const a = src.indexOf(from);
  expect(a, from).toBeGreaterThan(0);
  const b = src.indexOf(to, a);
  expect(b, to).toBeGreaterThan(a);
  return src.slice(a, b);
};

interface Case {
  readonly name: string;
  readonly file: string;
  readonly trigger: string;
  /** The rows of the table, from where they start to where they end. */
  readonly rows: readonly [string, string];
  readonly actions: readonly string[];
  readonly buttons: readonly string[];
  readonly fields: readonly (string | RegExp)[];
  readonly typed: RegExp;
}

const CASES: readonly Case[] = [
  {
    name: 'leave waiting for a decision',
    file: 'attendance/leave/page.tsx',
    trigger: 'Decide',
    rows: ['label="Leave waiting for a decision"', '</Table>'],
    actions: ['approveLeaveAction', 'rejectLeaveAction'],
    buttons: ['Approve', 'Reject'],
    fields: ['name="requestId"', 'name="pay"', 'name="reason"', '<Certificate'],
    typed: /typedFor\(sp, LEAVE_DECISION, g\.requestId, actor\.personId\)/,
  },
  {
    name: 'a dual-run compare line',
    file: 'reports/dual-run/[store]/[week]/page.tsx',
    trigger: 'Decide',
    rows: ['{lines.flatMap((l) => {', '</Table>'],
    actions: ['recordDualRunDispositionAction'],
    buttons: ['Record'],
    fields: ['name="storeId"', 'name="weekStart"', 'name="kind"', 'name="lineKey"', 'name="class"', /DISPOSITION_RULES\.ref/, /DISPOSITION_RULES\.note/],
    typed: /typedFor\(sp, DUAL_RUN_DISPOSITION, dispositionRecord\(l\.kind, l\.lineKey\), scope\.actor\.personId\)/,
  },
  {
    name: 'a returnable line',
    file: 'trade/returns/page.tsx',
    trigger: 'Return',
    rows: ['{returnableLines.map((l) => {', '</table>'],
    actions: ['recordReturnAction'],
    buttons: ['Return'],
    fields: ['name="store"', 'name="tradeOrderId"', 'name="tradeOrderLineId"', /RETURN_RECORD_RULES\.quantity/, /RETURN_RECORD_RULES\.reason/, 'name="saleable"', 'name="refund"', 'name="moneyAccountId"'],
    typed: /typedFor\(sp, RETURN_RECORD, l\.line_id, actor\.personId\)/,
  },
];

describe.each(CASES)('T-767 S2b: $name', (c) => {
  const src = read(c.file);
  const { window, without } = windowOf(src, c.trigger);

  it('the row has ONE control of its own: the window\'s button, and the row has no inline field or button', () => {
    const rows = between(without, c.rows[0], c.rows[1]);
    expect(controlsIn(rows)).toEqual([]);
    const full = between(src, c.rows[0], c.rows[1]);
    expect(controlsIn(full).filter((t) => t === 'FormModal')).toHaveLength(1);
    expect(src.match(new RegExp(`trigger="${c.trigger}"`, 'g'))).toHaveLength(1);
  });

  it('the trigger is a named, secondary, wordy button', () => {
    expect(window).toMatch(/triggerLabel=\{`[A-Za-z]+: /);
    expect(window).toContain('triggerVariant="secondary"');
    expect(window).toContain('triggerIcon={null}');
  });

  it('the window holds the original forms (same actions, in order) and their buttons', () => {
    const at = c.actions.map((a) => window.indexOf(`action={${a}}`));
    expect(at.every((i) => i > 0), c.actions.join(', ')).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const words = c.buttons.map((b) => window.search(new RegExp(`<SubmitButton[^>]*>\\s*${b}\\s*</SubmitButton>`)));
    expect(words.every((i) => i > 0), c.buttons.join(', ')).toBe(true);
    expect(words).toEqual([...words].sort((a, b) => a - b));
  });

  it('the window holds the original fields', () => {
    for (const f of c.fields) expect(typeof f === 'string' ? window.includes(f) : f.test(window), String(f)).toBe(true);
  });

  it('every form in the window ends with its DialogActions band (T-548 frame), except the certificate\'s own', () => {
    const forms = [...window.matchAll(/<\/(form|CheckedForm)>/g)];
    const bands = [...window.matchAll(/<\/DialogActions>\s*<\/(form|CheckedForm)>/g)];
    expect(forms.length).toBe(c.actions.length);
    expect(bands).toHaveLength(forms.length);
  });

  it('a refused save reopens this row: the window opens on the row\'s own typed slot', () => {
    expect(window).toMatch(/defaultOpen=\{[^}]*!== null\}/);
    expect(src).toMatch(c.typed);
  });
});

describe('T-767 S2b: the leave window keeps Approve first and Reject last, and the certificate inside it', () => {
  const { window } = windowOf(read('attendance/leave/page.tsx'), 'Decide');
  it('orders Approve, certificate, Reject', () => {
    const a = window.indexOf('approveLeaveAction');
    const cert = window.indexOf('<Certificate');
    const r = window.indexOf('rejectLeaveAction');
    expect(a).toBeGreaterThan(0);
    expect(cert).toBeGreaterThan(a);
    expect(r).toBeGreaterThan(cert);
  });
  it('the approved-leave table and the pending row no longer carry a loose Certificate beside the window', () => {
    const src = read('attendance/leave/page.tsx');
    const { without } = windowOf(src, 'Decide');
    const pending = between(without, 'label="Leave waiting for a decision"', '</Table>');
    expect(pending).not.toContain('<Certificate');
  });
});

describe('T-767 S5: an approved leave row shows the certificate to view and ONE Void button; the reason and the attach form live in the Void window', () => {
  const src = read('attendance/leave/page.tsx');
  const { window, without } = windowOf(src, 'Void');
  const approved = between(without, 'label="Approved leave"', '</Table>');
  it('the row has no inline field or button of its own (the View certificate button is the only other control)', () => {
    expect(controlsIn(approved)).toEqual([]);
    expect(approved).not.toContain('<Certificate ');
    expect(approved).not.toContain('PhotoUpload');
    expect((approved.match(/<CertificateView\b/g) ?? []).length).toBeLessThanOrEqual(1);
  });
  it('Void is a danger trigger with a wordy accessible name, 1 word on its face (the submit in the window stays secondary: the destructive census counts bare danger submits)', () => {
    expect(window).toContain('triggerVariant="danger"');
    expect(window).toContain('triggerIcon={null}');
    expect(window).toMatch(/triggerLabel=\{`Void leave: \$\{g\.personName\}, /);
    expect(window).toMatch(/defaultOpen=\{[^}]*!== null\}/);
    expect(src).toMatch(/typedFor\(sp, LEAVE_VOID, g\.requestId, actor\.personId\)/);
  });
  it('the window holds the original fields: attach certificate first, then the reason and Void last', () => {
    const cert = window.indexOf('<Certificate ');
    const form = window.indexOf('action={voidLeaveAction}');
    expect(cert).toBeGreaterThan(0);
    expect(form).toBeGreaterThan(cert);
    for (const f of ['name="requestId"', 'ATTENDANCE_LEAVE_VOID_RULES.reason']) expect(window).toContain(f);
    expect(window).toMatch(/<SubmitButton variant="secondary">\s*Void\s*<\/SubmitButton>\s*<\/DialogActions>\s*<\/CheckedForm>/);
  });
  it('a refused void keeps the reason and the request id for the window', () => {
    const f = new FormData();
    f.append('requestId', 'r9');
    f.append('reason', 'Wrong person');
    const slot = keepTyping(f, LEAVE_VOID, 'r9', { actorId: 'me' });
    expect(slot?.fields).toMatchObject({ reason: 'Wrong person' });
    expect(typedFor({ typed: slot }, LEAVE_VOID, 'r9', 'me')?.kind).toBe('typed');
    expect(typedFor({ typed: slot }, LEAVE_VOID, 'r8', 'me')).toBeNull();
    const body = read('attendance/leave/actions.ts');
    const at = body.indexOf('export async function voidLeaveAction');
    expect(body.slice(at, body.indexOf('\n}\n', at))).toMatch(/\{ error: errorMessage\(err\), typed: keepTyping\(formData, LEAVE_VOID,/);
  });
});

describe('T-767 S2b: the refusal comes back with the row id and the typed values', () => {
  const fd = (o: Record<string, string | string[]>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x);
    return f;
  };
  const cases: { def: typeof LEAVE_DECISION; record: string; sent: Record<string, string>; typed: Record<string, string> }[] = [
    { def: LEAVE_DECISION, record: 'r1', sent: { requestId: 'r1', pay: 'unpaid' }, typed: { pay: 'unpaid' } },
    { def: LEAVE_DECISION, record: 'r1', sent: { requestId: 'r1', reason: 'Short staffed that week' }, typed: { reason: 'Short staffed that week' } },
    { def: DUAL_RUN_DISPOSITION, record: dispositionRecord('cash_bank', 'cash:main'), sent: { storeId: 's1', kind: 'cash_bank', lineKey: 'cash:main', class: 'V1_DEFECT', ref: 'DEF-12', note: 'Old system double counts' }, typed: { class: 'V1_DEFECT', ref: 'DEF-12', note: 'Old system double counts' } },
    { def: RETURN_RECORD, record: 'line-1', sent: { tradeOrderLineId: 'line-1', quantity: '2.5', reason: 'Spoiled', saleable: 'false', refund: 'true', store: 's1' }, typed: { quantity: '2.5', reason: 'Spoiled', saleable: 'false', refund: 'true' } },
  ];
  it.each(cases)('$def.form: $sent', ({ def, record, sent, typed }) => {
    const slot = keepTyping(fd(sent), def, record, { actorId: 'me' });
    expect(slot, 'a refusal always has a slot, so the window can reopen').toBeDefined();
    expect(slot?.record).toBe(record);
    expect(slot?.fields).toMatchObject(typed);
    expect(typedFor({ typed: slot }, def, record, 'me')?.kind).toBe('typed');
    expect(typedFor({ typed: slot }, def, 'another-row', 'me')).toBeNull();
    expect(typedFor({ typed: slot }, def, record, 'someone-else')).toBeNull();
  });
  it('the dual-run line key is squeezed into what the flash cookie accepts (a-z 0-9 _ : -, 80 long), and two lines of one week differ', () => {
    for (const [kind, key] of [['sales_tender', 'none'], ['cash_bank', 'a|b c/d'], ['ap_supplier', 'SUP-ACME-77'], ['inventory_basis', 'x'.repeat(120)]] as const) {
      expect(dispositionRecord(kind, key)).toMatch(/^[A-Za-z0-9_:-]{1,80}$/);
    }
    expect(dispositionRecord('cash_bank', 'a')).not.toBe(dispositionRecord('cash_bank', 'b'));
    expect(dispositionRecord('cash_bank', 'a')).not.toBe(dispositionRecord('sales_tender', 'a'));
  });
});

describe('T-767 S2b: the actions only add the typed slot to their refusal', () => {
  const grab = (file: string, name: string) => {
    const s = read(file);
    const at = s.indexOf(`export async function ${name}`);
    return s.slice(at, s.indexOf('\n}\n', at));
  };
  it.each([
    ['attendance/leave/actions.ts', 'approveLeaveAction'],
    ['attendance/leave/actions.ts', 'rejectLeaveAction'],
    ['reports/dual-run/actions.ts', 'recordDualRunDispositionAction'],
    ['trade/returns/actions.ts', 'recordReturnAction'],
  ])('%s %s: every error redirect carries `typed`', (file, name) => {
    const body = grab(file, name);
    const errors = [...body.matchAll(/redirectWithFlash\([^\n]*\{ error:[^\n]*/g)].map((m) => m[0]);
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect(e, e).toMatch(/typed:\s*keepTyping\(/);
  });
});

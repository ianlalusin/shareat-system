/**
 * T-663 R9 - every control that runs a server action shows it is working at once and cannot be pressed twice.
 *
 * The kit's one pending pattern is `SubmitButton` (`useFormStatus`: disabled, spinner, "Saving…" until the action answers).
 * `ConfirmDestructive` and `Switch` carry it too. This guard scans the source, in three parts:
 *
 *   1. a `<Button type="submit">` inside a `<form action={fn}>` / `<CheckedForm action={fn}>` is refused (it would sit idle while the
 *      action runs) unless it is on the named list below.
 *   2. every such action form must hold a pending-wired control (`SubmitButton`, `ConfirmDestructive`, `Switch`) or be on a named list.
 *   3. a client file that awaits a `*Action(` must bind a busy flag to `disabled` / `busy`, or be on a named list whose reason is
 *      itself checked in the file that holds the pending state.
 *
 * Forms with `onSubmit` (the client forms) and GET filter forms (`action="/path"`) are not action forms: the first need their own
 * busy flag (part 3 reads that), the second only navigate.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SubmitButton } from '@/components/feedback/SubmitButton';

const SRC = join(__dirname, '..', 'src');

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) tsxFiles(p, out);
    else if (p.endsWith('.tsx') && !p.endsWith('.test.tsx')) out.push(p);
  }
  return out;
}
const rel = (f: string) => relative(SRC, f).split(sep).join('/');
const line = (s: string, i: number) => s.slice(0, i).split('\n').length;

const OPEN_ATTR = String.raw`(?:[^>=]|=>|=(?:"[^"]*"|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}))*`;
export const SUBMIT_BUTTON = new RegExp(String.raw`<Button\b${OPEN_ATTR}type="submit"`);

/** The body of every `<form action={...}>` / `<CheckedForm action={...}>` (a function action, no onSubmit), with its starting line. */
export function actionForms(source: string): { line: number; body: string }[] {
  const out: { line: number; body: string }[] = [];
  const re = /<(?:form|CheckedForm)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    let depth = 0;
    let k = m.index;
    for (; k < source.length; k++) {
      const c = source[k]!;
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    const open = source.slice(m.index, k + 1);
    if (!/\baction=\{/.test(open) || /\bonSubmit=/.test(open) || /\smethod="get"/i.test(open)) continue;
    const tag = /^<(\w+)/.exec(open)![1]!;
    const end = source.indexOf(`</${tag}>`, k);
    if (end < 0) continue;
    out.push({ line: line(source, m.index), body: source.slice(k, end) });
  }
  return out;
}

/** Client files that await a `...Action(`: the awaited call sits between "use client" and the end of the file. */
export function callsAnAction(source: string): boolean {
  return /^['"]use client['"]/m.test(source) && /\b\w+Action\s*\(/.test(source.replace(/\b(?:async\s+)?function\s+\w+Action\s*\(/g, ''));
}
const BUSY_BOUND = /\b(?:disabled|aria-busy|busy|pending)=\{[^}]*\b(?:busy|pending|saving|submitting|loading|working|sending|running|isPending|inFlight)\b/i;
export function bindsBusy(source: string): boolean {
  return BUSY_BOUND.test(source);
}

/** Part 1: a submit Button left inside an action form. `file:count` -> why it stays. */
const BUTTON_STAYS: Record<string, string> = {};
/** Part 2: an action form with no pending-wired control inside it. */
const NO_PENDING_CONTROL: Record<string, string> = {};
/** Part 3: a client file that awaits an action and shows its busy state elsewhere. Each reason is proven by `PROOF`. */
const CLIENT_EXEMPT: Record<string, { why: string; file: string; proof: RegExp }> = {
  'app/menu/ItemPrices.tsx': { why: 'the two price boxes save through MoneyBox: read only and busy while saving, and one save at a time', file: 'app/menu/MoneyBox.tsx', proof: /aria-busy={pending/ },
  'app/pos/_kitchen/Kitchen.tsx': {
    why: 'optimistic: the line leaves the board at once and a ref refuses a second press; the cancel dialog carries its own busy flag',
    file: 'app/pos/_kitchen/KitchenDialogs.tsx',
    proof: /disabled=\{!ready \|\| busy\}/,
  },
  'app/inventory/counts/[id]/EverydayCountList.tsx': { why: 'boxes save on typing (no button); Save all holds the busy flag', file: 'components/stock-count/SaveAll.tsx', proof: /disabled=\{busy\}/ },
  'app/opening-balances/stock-count/OpeningCountList.tsx': { why: 'boxes save on typing (no button); Save all holds the busy flag', file: 'components/stock-count/SaveAll.tsx', proof: /disabled=\{busy\}/ },
  'app/pos/_orders/Orders.tsx': { why: 'the unlock and correct dialogs hold the busy flag', file: 'app/pos/_orders/OrderDialogs.tsx', proof: /const \[busy, setBusy\] = useState\(false\)/ },
  'app/pos/_refills/Refills.tsx': { why: 'the count sheet receives `busy`', file: 'app/pos/_refills/Refills.tsx', proof: /<CountSheet [^>]*busy=\{busy\}/ },
  'app/items/at-store/TickTable.tsx': { why: 'each toggle is a Switch given `busy`', file: 'app/items/at-store/TickTable.tsx', proof: /<Switch [^>]*busy=\{service \|\| busy\}/ },
  'app/pos/_shell/PosShell.tsx': { why: 'sign-out runs in a transition and leaves the page', file: 'app/pos/_shell/PosShell.tsx', proof: /startTransition\(async \(\) => \{\s*await purgePosShell\(\);/ },
  'app/pos/_kitchen/RecentlyServed.tsx': { why: 'a poll, no button runs it', file: 'app/pos/_kitchen/RecentlyServed.tsx', proof: /recentlyServedAction\(/ },
  'app/pos/_lobby/ClaimsStrip.tsx': { why: 'a poll, no button runs it', file: 'app/pos/_lobby/ClaimsStrip.tsx', proof: /createClaimsPoller\(/ },
  'app/pos-fixes/WrongPaymentMethod.tsx': { why: 'the office submit runs inside CorrectPayment, whose Save holds the busy flag', file: 'app/pos/receipts/CorrectPayment.tsx', proof: /disabled=\{!ready \|\| busy\}/ },
  'app/items/ItemCodeField.tsx': { why: 'a read-only lookup while a name is typed; there is no button', file: 'app/items/ItemCodeField.tsx', proof: /suggestAction\(trimmed, itemId\)/ },
  'components/forms/EditableRecord.tsx': { why: 'its Save is `RecordSave`, which reads the form status', file: 'components/forms/EditableRecord.tsx', proof: /function RecordSave[\s\S]*useFormStatus\(\)/ },
};

const files = tsxFiles(SRC);

describe('T-663 R9: scanner controls', () => {
  it('actionForms finds a function-action form and skips an onSubmit form and a GET form', () => {
    const src = [
      '<form action={save}><Button type="submit">Save</Button></form>',
      '<form onSubmit={go} action={x}><Button type="submit">Go</Button></form>',
      '<form method="get" action="/r"><Button type="submit">Run</Button></form>',
    ].join('\n');
    expect(actionForms(src).map((f) => f.line)).toEqual([1]);
    expect(SUBMIT_BUTTON.test(actionForms(src)[0]!.body)).toBe(true);
  });
  it('actionForms skips a multi-line GET form with an expression action, and still catches the server-action form beside it', () => {
    const src = [
      '<form',
      '  method="get"',
      '  action={action}',
      '>',
      '  <Button type="submit" icon={null}>Show</Button>',
      '</form>',
      '<form',
      '  action={save}',
      '>',
      '  <Button type="submit">Save</Button>',
      '</form>',
    ].join('\n');
    expect(actionForms(src).map((f) => f.line)).toEqual([7]);
    expect(SUBMIT_BUTTON.test(actionForms(src)[0]!.body)).toBe(true);
  });
  it('bindsBusy accepts a busy-bound disabled and refuses a bare disabled', () => {
    expect(bindsBusy('<button disabled={busy}>')).toBe(true);
    expect(bindsBusy('<Switch busy={service || busy} />')).toBe(true);
    expect(bindsBusy('<button disabled={!ready}>')).toBe(false);
  });
});

describe('T-663 R9: server-action forms', () => {
  it('no submit <Button> sits idle inside an action form [kills: a Save with no pending state]', () => {
    const found: Record<string, number> = {};
    for (const f of files) {
      const n = actionForms(readFileSync(f, 'utf8')).filter((x) => SUBMIT_BUTTON.test(x.body)).length;
      if (n > 0) found[rel(f)] = n;
    }
    expect(Object.keys(found).sort()).toEqual(Object.keys(BUTTON_STAYS).sort());
  });

  it('every action form holds a pending-wired control (SubmitButton, ConfirmDestructive, Switch, or SalesDayForm, whose Save is a SubmitButton) or is named', () => {
    const lacking: string[] = [];
    for (const f of files) {
      for (const form of actionForms(readFileSync(f, 'utf8'))) {
        if (!/<(?:SubmitButton|ConfirmDestructive|Switch|SalesDayForm|PendingFieldset|PendingFormMirror|PendingReport)\b/.test(form.body) && !SUBMIT_BUTTON.test(form.body)) lacking.push(`${rel(f)}:${form.line}`);
      }
    }
    expect(lacking.sort()).toEqual(Object.keys(NO_PENDING_CONTROL).sort());
  });

  it('no raw <button type="submit"> sits in an action form: use SubmitButton, or wrap a text button in PendingFieldset [kills: Confirm / Retire pressed twice]', () => {
    const raw: string[] = [];
    for (const f of files) {
      for (const form of actionForms(readFileSync(f, 'utf8'))) if (/<button[^>]*type="submit"/.test(form.body) && !/<PendingFieldset/.test(form.body)) raw.push(`${rel(f)}:${form.line}`);
    }
    expect(raw).toEqual([]);
  });

  it('the pending wiring is really in the kit (a mutant that removes it fails here)', () => {
    const read = (p: string) => readFileSync(join(SRC, p), 'utf8');
    expect(read('components/feedback/SubmitButton.tsx')).toMatch(/useFormStatus\(\)/);
    expect(read('components/feedback/SubmitButton.tsx')).toMatch(/disabled=\{state\.disabled \|\| disabled \|\| blocked\}/);
    expect(read('components/ui/ConfirmDestructive.tsx')).toMatch(/<SubmitButton\b/);
    expect(read('components/feedback/PendingFieldset.tsx')).toMatch(/useFormStatus\(\)[\s\S]*pending/);
    expect(read('components/ui/Switch.tsx')).toMatch(/<PendingFieldset\b/);
    expect(read('components/feedback/PendingControls.tsx')).toContain('document.querySelectorAll');
    expect(read('components/feedback/PendingControls.tsx')).toContain('button[form=');
  });
});

describe('T-663 R9: SubmitButton carries what the converted buttons had', () => {
  it('passes name, value, aria-label and the danger variant through to the button', () => {
    const html = renderToStaticMarkup(createElement(SubmitButton, { children: 'Deny', name: 'decision', value: 'no', 'aria-label': 'Deny it', variant: 'danger' }));
    expect(html).toMatch(/name="decision"/);
    expect(html).toMatch(/value="no"/);
    expect(html).toMatch(/aria-label="Deny it"/);
    expect(html).toMatch(/border-danger/);
  });
});

describe('T-663 R9: client files that await an action', () => {
  it('each binds a busy flag to disabled/busy, or is named and its proof holds', () => {
    const unnamed: string[] = [];
    for (const f of files) {
      const s = readFileSync(f, 'utf8');
      if (!callsAnAction(s) || bindsBusy(s)) continue;
      if (!(rel(f) in CLIENT_EXEMPT)) unnamed.push(rel(f));
    }
    expect(unnamed).toEqual([]);
    for (const [file, e] of Object.entries(CLIENT_EXEMPT)) {
      expect(readFileSync(join(SRC, e.file), 'utf8'), `${file}: ${e.why}`).toMatch(e.proof);
    }
  });
});

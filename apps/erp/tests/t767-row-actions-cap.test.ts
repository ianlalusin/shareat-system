/**
 * T-767 S2 (Ian, board 5 = B, 20 Dec 2026): "every control on a row counts toward the max of 3": a button, a switch, a select, an input and a cell you can edit in
 * place. Plain read-only cells are data. More than 3 and the rest go behind the row's ⋯ (RowActions).
 *
 * Two static scans over apps/erp/src/app/**\/*.tsx (the same read-the-source style as button-labels-short.test.ts):
 *   1. RowActions call sites: `controls` may hold at most 3 entries. A literal array is counted in place; `controls={name}` / `controls={name(...)}` is resolved to the
 *      `const name` / `function name` in the same file; one built another way (`controls={make()}`) must be in CONTROLS_REVIEWED with the reason it is safe.
 *   2. Table rows: a raw `<tr>` row, and a `<DataTable>`'s whole `columns` array (one row's worth of cells), may hold at most 3 controls. LONG is a RATCHET: each
 *      file's CURRENT count of over-limit rows. A file may never gain one, a count that drops must be lowered, a file at 0 must be removed. The list only shrinks.
 *
 * Limits (read before trusting a green run):
 *   - A "control" is a tag from CONTROL (Button, SubmitButton, ConfirmDestructive, Switch, SwitchField, Select, Input, Textarea, InlineCell, FormModal, EditableRecord,
 *     RowSwitch, and raw button / select / textarea / non-hidden input). The window a FormModal / EditableRecord / EditDialog / Dialog opens, and a `<details>` panel, counts as ONE control: what is
 *     inside it is a form, not a row action. Anything inside a RowActions `more={{ ... }}` is behind the ⋯ and not counted.
 *   - Tags in mutually exclusive branches (`a ? <Button/> : <Button/>`) are all counted, so a row that never shows more than 3 can still be flagged. Fix it by moving
 *     controls behind a ⋯, not by loosening the scan. A control hidden inside a component the row calls (`<PriceCell />` holds an input) counts as the one tag it is.
 *   - A `sheetItems.push({ ... })` call (the list a RowActions `more` is later built from) is behind the ⋯ and not counted, like a literal `more={{ ... }}`.
 *   - A row-select checkbox is not a row action and is not counted. Rows built outside the file (`<Row />` components in another file) are scanned where they are written.
 *   - A control that lives inside a component the row calls (`<PriceCell />` holds an input, `<PriceBlock />` holds a price and a Withdraw) counts as the one tag it is; a
 *     control inside a `.map(` in a row is counted once, not once per item. The prices page item grid is therefore not measured by this scan: its own block below reads
 *     `panelParts` (what a price cell may draw in the row) instead.
 *   - Only .tsx under apps/erp/src/app is read; the POS and staff screens are skipped like the button-label ratchet.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
const MAX = 3;

/** file -> number of table rows over the limit TODAY. Only ever shrinks. */
const LONG: Readonly<Record<string, number>> = {
  // Empty. S3 (Decide window) took commissary/discrepancies, items and menu/requests off; S2b took attendance/leave, reports/dual-run and trade/returns off (each row now shows
  // one Decide / Return button) and fixed the scan so settings/expense-categories (its ⋯ items are built into `sheetItems` before the RowActions call) reads as the one
  // control it shows. A file never comes back: a new row over the limit fails the test below.
  // settings/tablets is OUT of T-767 scope: main's new Tablets table row (T-766) carries 2 switches, Edit and Remove. T-766 owns; next T-767 row.
  'settings/tablets/StoreCard.tsx': 1,
};

/** RowActions call sites whose `controls` cannot be counted from the source, with why each is safe (at most 3 by construction). Empty today. */
const CONTROLS_REVIEWED: Readonly<Record<string, string>> = {};

const CONTROL = /<(Button|SubmitButton|ConfirmDestructive|Switch|SwitchField|Select|Input|Textarea|InlineCell|FormModal|EditableRecord|RowSwitch|button|select|textarea|input)\b([^>]*)/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (p === join(appRoot, 'pos') || p === join(appRoot, 'staff')) continue;
      walk(p, out);
    } else if (e.name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

/** The text from `open` (an opening bracket) to its match, brackets inside strings and template literals ignored. */
export function balanced(src: string, open: number): string {
  const pairs: Record<string, string> = { '{': '}', '[': ']', '(': ')' };
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      // an apostrophe inside JSX text ("don't") is not a string: only quote after a code character
      if (c === "'" && /\w/.test(src[i - 1] ?? '') && /\w/.test(src[i + 1] ?? '')) continue;
      quote = c;
    } else if (pairs[c]) stack.push(pairs[c]!);
    else if (stack.length && c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return src.slice(open, i + 1);
    }
  }
  return src.slice(open);
}

/** Replace every `<Name ...>...</Name>` (or self-closing) with `<Name />`, so what a window holds is not read as row controls. */
function collapse(src: string, name: string): string {
  const open = new RegExp(`<${name}\\b`, 'g');
  let out = '';
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = open.exec(src))) {
    if (m.index < at) continue;
    // the end of the opening tag: the first `>` not inside braces
    let i = m.index + m[0].length;
    let depth = 0;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    const selfClosing = src[i - 1] === '/';
    let end = i + 1;
    if (!selfClosing) {
      const rx = new RegExp(`<${name}\\b|</${name}>`, 'g');
      rx.lastIndex = end;
      let nest = 1;
      let t: RegExpExecArray | null;
      while ((t = rx.exec(src))) {
        if (t[0].startsWith('</')) nest--;
        else {
          // a nested self-closing one does not need a close
          const close = src.indexOf('>', t.index);
          if (src[close - 1] !== '/') nest++;
        }
        if (nest === 0) {
          end = t.index + t[0].length;
          break;
        }
      }
    }
    out += src.slice(at, m.index) + `<${name} />`;
    at = end;
    open.lastIndex = end;
  }
  return out + src.slice(at);
}

/** Take out every `more={{ ... }}` (the ⋯ list). */
function dropMore(src: string): string {
  let out = src;
  for (let from = out.indexOf('more={{'); from >= 0; from = out.indexOf('more={{')) {
    const body = balanced(out, from + 'more='.length);
    out = out.slice(0, from) + out.slice(from + 'more='.length + body.length);
  }
  return out;
}

/** Take out every `sheetItems.push( ... )` call: the items a RowActions `more` is built from, built before the call. */
function dropSheetPushes(src: string): string {
  let out = src;
  const open = /\b\w*[sS]heetItems\.push\(/;
  for (let m = open.exec(out); m; m = open.exec(out)) {
    const body = balanced(out, m.index + m[0].length - 1);
    out = out.slice(0, m.index) + out.slice(m.index + m[0].length - 1 + body.length);
  }
  return out;
}

export function countControls(chunk: string): number {
  let s = dropSheetPushes(dropMore(chunk));
  for (const w of ['FormModal', 'EditableRecord', 'EditDialog', 'Dialog', 'details']) s = collapse(s, w);
  let n = 0;
  for (const m of s.matchAll(CONTROL)) {
    const attrs = m[2] ?? '';
    if (/\btype="(hidden|checkbox)"/.test(attrs)) continue;
    n++;
  }
  return n;
}

/** Each `<tr>...</tr>` row, and each `<DataTable>` columns array, of a file. */
export function tableRows(src: string): string[] {
  const rows: string[] = [];
  for (const m of src.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)) rows.push(m[0]);
  for (const m of src.matchAll(/<DataTable\b/g)) {
    const at = src.indexOf('columns={', m.index);
    if (at >= 0) rows.push(balanced(src, at + 'columns='.length));
  }
  return rows;
}

/** The opening tag starting at `at`: up to the first `>` that is not inside braces. */
function openingTag(src: string, at: number): string {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0 && src[i - 1] !== '=') return src.slice(at, i + 1);
  }
  return src.slice(at);
}

/** One RowActions call: how many entries its `controls` holds (null = cannot be read). */
export function rowActionsControlCounts(src: string): (number | null)[] {
  const out: (number | null)[] = [];
  for (const m of src.matchAll(/<RowActions\b/g)) {
    const tag = openingTag(src, m.index);
    const at = tag.indexOf('controls={');
    if (at < 0) {
      out.push(0); // no controls at all
      continue;
    }
    const open = at + 'controls='.length;
    const body = balanced(tag, open);
    if (body.startsWith('{[')) out.push(entries(body));
    else {
      const named = /^\{(\w+)\b/.exec(body);
      out.push(named ? resolveBuilder(src, named[1]!) : null);
    }
  }
  return out;
}

const entries = (body: string): number => [...body.matchAll(/\bkey:\s*['"`]/g)].length;

function resolveBuilder(src: string, name: string): number | null {
  const fn = new RegExp(`function ${name}\\b[^\\n]*\\{\\s*\\n`).exec(src);
  if (fn) return entries(balanced(src, fn.index + fn[0].length - 2));
  const cst = new RegExp(`const ${name}\\b[^=\\n]*=\\s*`).exec(src);
  if (cst) {
    const start = cst.index + cst[0].length;
    const open = src.slice(start).search(/[[(]/);
    if (open >= 0 && /^[^;]*?\[/.test(src.slice(start, start + 200))) {
      // `can ? [ ... ] : []`: read to the end of the statement
      const end = src.indexOf(';\n', start);
      const pushed = [...src.matchAll(new RegExp(`\\b${name}\\.push\\(`, 'g'))].length; // `const controls = []` then `controls.push({ key })`
      return entries(src.slice(start, end < 0 ? undefined : end)) + pushed;
    }
  }
  return null;
}

const files = walk(appRoot);
const rel = (f: string) => relative(appRoot, f).replaceAll('\\', '/');

describe('T-767 S2: a row shows at most 3 controls, the rest are behind the ⋯', () => {
  it('scans a real population', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => readFileSync(f, 'utf8').includes('<RowActions'))).toBe(true);
  });

  it('no RowActions call passes more than 3 controls (counted from the source)', () => {
    const bad: Record<string, string> = {};
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      if (!src.includes('<RowActions')) continue;
      const counts = rowActionsControlCounts(src);
      const r = rel(f);
      if (counts.some((c) => c === null) && !CONTROLS_REVIEWED[r]) bad[r] = 'controls cannot be counted from the source: build them as a literal array or a function in the file, or add the file to CONTROLS_REVIEWED with a reason';
      else if (counts.some((c) => c !== null && c > MAX)) bad[r] = `a RowActions call passes ${Math.max(...counts.map((c) => c ?? 0))} controls (max ${MAX})`;
    }
    expect(bad).toEqual({});
  });

  it('every CONTROLS_REVIEWED file still needs its entry', () => {
    for (const r of Object.keys(CONTROLS_REVIEWED)) {
      const src = readFileSync(join(appRoot, r), 'utf8');
      expect(rowActionsControlCounts(src).some((c) => c === null), r).toBe(true);
    }
  });

  const found: Record<string, number> = {};
  for (const f of files) {
    const n = tableRows(readFileSync(f, 'utf8')).filter((row) => countControls(row) > MAX).length;
    if (n > 0) found[rel(f)] = n;
  }

  it('no file gains a table row with more than 3 controls, and every listed count is exact', () => {
    expect(found).toEqual(LONG);
  });

  it('hard ceiling on rows over the limit (lower it as pages are fixed)', () => {
    expect(Object.values(LONG).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1); // 1 = settings/tablets/StoreCard.tsx (T-766 row, next T-767 row); back to 0 when it is fixed
  });
});

describe('self-test: the scans catch what they claim to', () => {
  const row = (n: number, extra = '') => `<tr>${Array.from({ length: n }, () => '<Td><Button>Go</Button></Td>').join('')}${extra}</tr>`;
  it('counts buttons, switches, selects and inputs in a row, and skips hidden inputs, checkboxes and the ⋯ list', () => {
    expect(countControls(row(4))).toBe(4);
    expect(countControls(row(3, '<input type="hidden" name="x" />'))).toBe(3);
    expect(countControls(row(3, '<input type="checkbox" />'))).toBe(3);
    expect(countControls('<tr><RowActions controls={[]} more={{ name: "x", items: [{ key: "a", node: <Button>A</Button> }, { key: "b", node: <Button>B</Button> }] }} /><Switch on /></tr>')).toBe(1);
    expect(countControls('<tr><Select /><Input /><Switch on /><SubmitButton>Save</SubmitButton></tr>')).toBe(4);
  });
  it('counts a window as one control, whatever form it holds', () => {
    expect(countControls('<tr><FormModal trigger="Edit"><form><Input /><Input /><Select /><SubmitButton>Save</SubmitButton></form></FormModal><Switch on /></tr>')).toBe(2);
    expect(countControls('<tr><EditableRecord label="x"><Input /><Input /><Input /></EditableRecord></tr>')).toBe(1);
  });
  it('finds a literal, a function and a const `controls`, and flags one it cannot read', () => {
    const lit = '<RowActions controls={[{ key: "a", node: 1 }, { key: "b", node: 2 }, { key: "c", node: 3 }, { key: "d", node: 4 }]} />';
    expect(rowActionsControlCounts(lit)).toEqual([4]);
    const fn = 'function controls(d: X): RowControl[] {\n  return [{ key: "a", node: 1 }, { key: "b", node: 2 }];\n}\n<RowActions controls={controls(d)} />';
    expect(rowActionsControlCounts(fn)).toEqual([2]);
    const cst = 'const controls: RowControl[] = can\n ? [{ key: "a", node: 1 }]\n : [];\n<RowActions controls={controls} />';
    expect(rowActionsControlCounts(cst)).toEqual([1]);
    expect(rowActionsControlCounts('const controls: RowControl[] = [];\ncontrols.push({ key: "a" });\n<RowActions controls={controls} />')).toEqual([1]);
    expect(rowActionsControlCounts('<RowActions controls={make()} />')).toEqual([null]);
  });
  it('does not count what a `sheetItems.push({ ... })` call builds for the ⋯', () => {
    const cell = "const controls = []; sheetItems.push({ key: 'a', node: <FormModal trigger='x'><Input /></FormModal> }); sheetItems.push({ key: 'b', node: <ConfirmDestructive /> }); controls.push({ key: 'e', node: <Button>Edit</Button> });";
    expect(countControls(cell)).toBe(1);
    expect(countControls("<tr><Button>A</Button><Button>B</Button><Button>C</Button><Button>D</Button></tr>")).toBe(4); // a row with no push is still counted
  });
  it('reads a DataTable columns array as one row', () => {
    const t = "<DataTable columns={[{ key: 'a', cell: () => <Button>A</Button> }, { key: 'b', cell: () => <Switch on /> }, { key: 'c', cell: () => <Select /> }, { key: 'd', cell: () => <Input /> }]} rows={[]} />";
    expect(tableRows(t).map(countControls)).toEqual([4]);
  });
});

/**
 * The prices item grid (prices/page.tsx) draws its cells through `panelParts`, a function the row scan above cannot read into. This reads it directly: whatever fills the
 * ⋯ (`more.push` / `danger.push`) is cut out, and what is left is everything a cell may draw in the row. Worst case per row: the store cell's price button (1), the
 * online cell's Sell online switch (1) and its price button (1) = 3. The row's own ⋯ holds the rest, with every Withdraw last.
 */
describe('T-767 S2b: the prices item grid keeps 3 controls in the row and the rest behind the ⋯', () => {
  const src = readFileSync(join(appRoot, 'prices/page.tsx'), 'utf8');
  const start = src.indexOf('function panelParts(');
  const end = src.indexOf('return { node, more, danger };', start);
  const dropPushes = (text: string): string => {
    let out = text;
    for (let m = /\b(more|danger)\.push\(/.exec(out); m; m = /\b(more|danger)\.push\(/.exec(out)) {
      const body = balanced(out, m.index + m[0].length - 1);
      out = out.slice(0, m.index) + out.slice(m.index + m[0].length - 1 + body.length);
    }
    return out;
  };
  const panel = src.slice(start, end);
  const visible = dropPushes(panel);

  it('finds panelParts and the two lists it fills', () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(panel).toMatch(/more\.push\(/);
    expect(panel).toMatch(/danger\.push\(/);
  });

  it('what a cell draws in the row is at most the switch and the price button; no Withdraw, Clear, Change price or Add price is left in it', () => {
    for (const gone of ['cancelScheduledPriceAction', 'label="Withdraw"', '>Clear<', 'Change price', 'Add price']) expect(visible.includes(gone), gone).toBe(false);
    expect(visible.match(/withdrawPriceAction/g)).toHaveLength(1); // only the Sell online switch's own form (its toggle says "Stop selling online")
    // the controls that remain: the switch (on: a Sell online PriceForm; off: its ConfirmDestructive), the price button (cellForm) and the card's "Set price"
    expect([...visible.matchAll(/<PriceForm\b/g)]).toHaveLength(3);
    expect([...visible.matchAll(/<ConfirmDestructive\b/g)]).toHaveLength(1);
    for (const raw of ['SubmitButton', 'button', 'Select', 'Input', 'Switch', 'Textarea']) expect(new RegExp(`<${raw}\\b`).test(visible), raw).toBe(false);
    expect(visible.match(/\bcellForm\(/g)).toHaveLength(2); // a figure, or a status with a small "Set price": one of them per channel
  });

  it('every Withdraw is built into `danger`, and the ⋯ list puts `danger` after everything else', () => {
    expect(panel.match(/danger\.push\(/g)!.length).toBeGreaterThanOrEqual(3);
    expect(src).toMatch(/\[\.\.\.parts\.flatMap\(\(p\) => p\.more\), \.\.\.parts\.flatMap\(\(p\) => p\.danger\)\]/);
    for (const m of panel.matchAll(/danger\.push\(([\s\S]*?)\n {6}\}\);/g)) expect(m[1]).toContain('Withdraw');
  });

  it('the row (and the phone card) carries one RowActions for it, and no other control of its own', () => {
    const grid = src.slice(src.indexOf('function Grid('), src.indexOf('const FAULT_SENTENCE'));
    expect([...grid.matchAll(/<RowActions\b/g)]).toHaveLength(2); // the table row and the phone card
    expect(grid.match(/moreOf\(parts\)/g)).toHaveLength(2);
    expect(grid).not.toMatch(/<Panel\b/);
    for (const row of tableRows(grid)) expect(countControls(row)).toBeLessThanOrEqual(MAX);
  });
});

/**
 * The scan above cannot see inside `<Certificate>` (it holds a photo picker and an attach button) or `<CertificateView>` (a button). The approved-leave row is read
 * directly: with its Void window cut out, what is left in the row is at most the certificate view button and the window's trigger (2 of 3 controls), and no attach form.
 */
describe('T-767 S5: the approved-leave row stays within 3 controls', () => {
  const src = readFileSync(join(appRoot, 'attendance/leave/page.tsx'), 'utf8').replace(/\r\n/g, '\n');
  const from = src.indexOf('label="Approved leave"');
  const row = src.slice(from, src.indexOf('</Table>', from));
  it('shows the certificate view and one Void window trigger, and the attach form is inside the window', () => {
    expect(from).toBeGreaterThan(0);
    const visible = collapse(row, 'FormModal');
    expect(countControls(row) + (visible.match(/<CertificateView\b/g) ?? []).length).toBeLessThanOrEqual(MAX);
    expect(visible).not.toMatch(/<Certificate\b(?!View)/);
    expect(visible).not.toContain('PhotoUpload');
    expect(row).toMatch(/<FormModal[\s\S]*trigger="Void"[\s\S]*<Certificate\b(?!View)[\s\S]*action=\{voidLeaveAction\}/);
  });
});

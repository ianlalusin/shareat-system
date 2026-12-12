/**
 * T-691 S1 - the form-layout guard. Static: reads source under `apps/erp/src`; no DB, no render. The implementation is
 * `scripts/form-grid-census.mjs`, shared with `npm run form-grid:baseline`. Spec: docs/tasks/691-form-layout-system.md (C:/shareat/691-spec.md).
 *
 * THE RULE: a form is ONE grid of equal tracks (`FormGrid`); a field spans whole tracks (S = 1, M = 2, L = row), never its own width; a phone row
 * holds one field except a `FieldGroup` (2, or 3 tiny controls). THE RATCHET: `t691-form-grid-baseline.json` holds {violations, hygiene} per AREA
 * (the old `form-grid-baseline.json` belongs to the T-384 guard). An area ABOVE its baseline fails and lists its worst files; BELOW fails too and
 * says to run `npm run form-grid:baseline`; an area at 0 is absolute and the failure prints file:line.
 * THE ESCAPE: a line with `form-grid-ok: <reason>`; a bare `form-grid-ok` fails. Allowlist: print documents, the clock kiosk. POS escapes with `v1 copy`.
 * The real-layout (browser) half lives in `apps/erp/browser-tests/t691-form-layout.mjs`.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// @ts-expect-error - a plain .mjs module shared with the baseline script; no type declarations.
import { AREA_NAMES, readBaseline, scanAll, scanSource } from '../../../scripts/form-grid-census.mjs';
import { Field, FieldGroup, FormGrid, FormSection } from '../src/components/ui/FormGrid';
import { Input } from '../src/components/ui/Input';
import { Select } from '../src/components/ui/Select';

type Hit = { line: number; rule: number; text: string };
type Scan = { violations: Hit[]; hygiene: { line: number }[]; bare: number[] };
const scan = (src: string, path = 'apps/erp/src/app/x/page.tsx') => scanSource(src, path) as Scan;
const rules = (src: string) => scan(src).violations.map((v) => v.rule);

describe('T-691: the classifier', () => {
  it('counts an explicit layout= as hygiene, not a violation', () => {
    const r = scan('<FormGrid layout="fields"><Field label="A"><Input name="a" /></Field></FormGrid>');
    expect(r.violations).toEqual([]);
    expect(r.hygiene).toHaveLength(1);
  });
  it('rule 1: a FormGrid className that hand-sets the tracks', () => {
    expect(rules('<FormGrid className="grid-cols-3 sm:grid-cols-6">x</FormGrid>')).toEqual([1]);
    expect(rules('<FormGrid className="mt-4 col-span-2">x</FormGrid>')).toEqual([1]);
    expect(rules('<FormGrid className="mt-4">x</FormGrid>')).toEqual([]);
  });
  it('rule 2: a hand layout around controls, in a form file, outside a FormGrid', () => {
    expect(rules('<form>\n<div className="grid grid-cols-2 gap-4">\n<Field label="A"><Input name="a" /></Field>\n</div>\n</form>')).toContain(2);
    expect(rules('<form>\n<FormGrid>\n<div className="flex flex-wrap">\n<Field label="A"><Input name="a" /></Field>\n</div>\n</FormGrid>\n</form>')).not.toContain(2);
    expect(rules('<div className="grid grid-cols-2">\n<Input name="a" />\n</div>')).toEqual([]); // no form in the file
    expect(rules('<form>\n<p className="flex flex-wrap">\n<label>x</label>\n</p>\n</form>')).toEqual([]);
  });
  it('rule 3: a hand width on a control inside a Field', () => {
    const src = (cls: string) => `<FormGrid>\n<Field label="A">\n<Input name="a" className="${cls}" />\n</Field>\n</FormGrid>`;
    expect(rules(src('w-28'))).toEqual([3]);
    expect(rules(src('max-w-xs'))).toEqual([3]);
    expect(rules(src('sm:w-[12rem]'))).toEqual([3]);
    expect(rules(src('w-full min-w-0'))).toEqual([]);
  });
  it('rule 4: two loose Fields outside a FormGrid (one alone is not a stack)', () => {
    expect(rules('<Field label="A"><Input name="a" /></Field>')).toEqual([]);
    expect(rules('<div>\n<Field label="A"><Input name="a" /></Field>\n<Field label="B"><Input name="b" /></Field>\n</div>')).toEqual([4, 4]);
    expect(rules('<FormGrid>\n<Field label="A"><Input name="a" /></Field>\n<Field label="B"><Input name="b" /></Field>\n</FormGrid>')).toEqual([]);
  });
  it('rule 5: a FieldGroup is 2 or 3 Fields; a triple needs tiny controls', () => {
    const f = (n: number, tiny = false) => Array.from({ length: n }, (_, i) => `<Field label="F${i}"${tiny ? ' tiny' : ''}><Input name="f${i}" /></Field>`).join('\n');
    const wrap = (inner: string) => `<FormGrid>\n<FieldGroup>\n${inner}\n</FieldGroup>\n</FormGrid>`;
    expect(rules(wrap(f(1)))).toEqual([5]);
    expect(rules(wrap(f(4)))).toEqual([5]);
    expect(rules(wrap(f(2)))).toEqual([]);
    expect(rules(wrap(f(3)))).toEqual([5]);
    expect(rules(wrap(f(3, true)))).toEqual([]);
  });
  it('the escape needs a reason; print documents and the clock are allowlisted', () => {
    const bad = '<FormGrid className="grid-cols-3">x</FormGrid>';
    expect(scan(`${bad} {/* form-grid-ok: v1 copy */}`).violations).toEqual([]);
    expect(scan(`${bad} {/* form-grid-ok */}`).bare).toEqual([1]);
    expect(scan(bad, 'apps/erp/src/app/clock/page.tsx').violations).toEqual([]);
    expect(scan(bad, 'apps/erp/src/app/ap/print/page.tsx').violations).toEqual([]);
  });
});

describe('T-691: no bare escapes', () => {
  const world = scanAll() as { areas: Record<string, { violations: number; hygiene: number; files: Map<string, Hit[]> }>; bare: { file: string; line: number }[] };
  it('every `form-grid-ok` carries a reason', () => {
    expect(world.bare.map((b) => `${b.file}:${b.line}`)).toEqual([]);
  });

  describe('the per-area ratchet (apps/erp/tests/t691-form-grid-baseline.json; `npm run form-grid:baseline` after a fix)', () => {
    const baseline = readBaseline().areas as Record<string, { violations: number; hygiene: number }>;
    it('the baseline names exactly the areas the census knows', () => {
      expect(Object.keys(baseline).sort()).toEqual([...AREA_NAMES].sort());
    });
    for (const name of AREA_NAMES as string[]) {
      it(`${name}: violations are not above the baseline, and the baseline is current`, () => {
        const a = world.areas[name]!;
        const b = baseline[name]!;
        const worst = [...a.files.entries()].sort((x, y) => y[1].length - x[1].length);
        if (b.violations === 0 && a.violations > 0) {
          const lines = worst.flatMap(([f, hs]) => hs.map((h) => `${f}:${h.line}  [${h.rule}] ${h.text}`)).slice(0, 40);
          expect.fail(`${name} is at 0: a form is one FormGrid, fields take S/M/L, no hand widths. ${a.violations} found:\n${lines.join('\n')}`);
        }
        if (a.violations > b.violations) {
          const lines = worst.slice(0, 8).map(([f, hs]) => `${hs.length}  ${f} (e.g. :${hs[0]!.line} [${hs[0]!.rule}] ${hs[0]!.text})`);
          expect.fail(`${name}: ${a.violations} form-layout violations, baseline ${b.violations}. Put the fields in one FormGrid with size S/M/L. Worst files:\n${lines.join('\n')}`);
        }
        if (a.violations < b.violations) expect.fail(`${name}: violations fell ${b.violations} -> ${a.violations}. Run \`npm run form-grid:baseline\` and commit apps/erp/tests/t691-form-grid-baseline.json so it only goes down.`);
        expect(a.hygiene, `${name}: explicit layout= grew past ${b.hygiene}; FormGrid ignores it, drop it.`).toBeLessThanOrEqual(b.hygiene);
        if (a.hygiene < b.hygiene) expect.fail(`${name}: layout= fell ${b.hygiene} -> ${a.hygiene}. Run \`npm run form-grid:baseline\`.`);
      });
    }
  });
});

describe('T-691: the component contract', () => {
  const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);
  it('every old width / span spelling is an S / M / L alias and no field sets its own width', () => {
    const size = (props: Parameters<typeof Field>[0]) => /erp-fs-([SML])/.exec(html(createElement(Field, props, createElement(Input, { name: 'x' }))))?.[1];
    for (const w of ['short', 'code', 'date'] as const) expect(size({ label: 'A', width: w }), w).toBe('S');
    expect(size({ label: 'A', width: 'name' })).toBe('M');
    for (const w of ['long', 'full'] as const) expect(size({ label: 'A', width: w }), w).toBe('L');
    expect(size({ label: 'A', span: 'wide' })).toBe('M');
    expect(size({ label: 'A', span: 'full' })).toBe('L');
    expect(size({ label: 'A', size: 'M', width: 'short' })).toBe('M');
    expect(size({ label: 'A' })).toBe('S');
  });
  it('a select with an option longer than 18 characters is M, a short one is S', () => {
    const mk = (opt: string) => html(createElement(Field, { label: 'A' }, createElement(Select, { name: 'who' }, createElement('option', { value: '1' }, opt))));
    expect(mk('Metro Wholesale Foods Trading')).toContain('erp-fs-M');
    expect(mk('Lipa')).toContain('erp-fs-S');
  });
  it('FormGrid is one container + one grid; layout / cols are accepted; a track className lands on the grid element', () => {
    for (const layout of ['fields', 'grid', 'pairs'] as const) {
      const out = html(createElement(FormGrid, { layout }, 'x'));
      expect(out).toContain('erp-form-grid');
      expect(out).toContain('erp-form-tracks');
    }
    expect(html(createElement(FormGrid, { cols: 3 }, 'x'))).toContain('data-cols="3"');
    expect(html(createElement(FormGrid, { cols: 4 }, 'x'))).not.toContain('data-cols');
    const out = html(createElement(FormGrid, { className: 'mt-4 grid-cols-3' }, 'x'));
    expect(out).toMatch(/class="erp-form-grid mt-4"><div class="erp-form-tracks grid-cols-3"/);
  });
  it('FieldGroup takes 2 or 3 Fields; 1 or 4 throws', () => {
    const fields = (n: number) => Array.from({ length: n }, (_, i) => createElement(Field, { key: i, label: `F${i}` }, createElement(Input, { name: `f${i}` })));
    expect(() => html(createElement(FieldGroup, null, ...fields(1)))).toThrow(/2 or 3/);
    expect(() => html(createElement(FieldGroup, null, ...fields(4)))).toThrow(/2 or 3/);
    expect(html(createElement(FieldGroup, null, ...fields(2)))).toContain('data-n="2"');
    expect(html(createElement(FieldGroup, null, ...fields(3)))).toContain('data-n="3"');
  });
  it('the label is one inline flow, so the (?) follows the last word', () => {
    const out = html(createElement(Field, { label: 'Delivery fee', hint: 'Optional.' }, createElement(Input, { name: 'deliveryFee' })));
    expect(out).toMatch(/class="erp-field-label block[^"]*">Delivery fee<span class="erp-help-tip-wrap/);
  });
  it('a field shown by a choice hides ITSELF: the visible Markup and the Margin alert are both direct grid items with the same subgrid root', () => {
    const mk = (label: string, name: string, hidden?: boolean) => createElement(Field, { label, width: 'short', hidden }, createElement(Input, { name }));
    const out = html(createElement(FormGrid, null,
      mk('Fixed price', 'fixedAmount', true), mk('Markup (%)', 'markupPercent', false), mk('Margin alert (%), optional', 'marginAlertThresholdPct')));
    const roots = [...out.matchAll(/<label class="block (erp-form-field[^"]*)"([^>]*)>/g)];
    expect(roots).toHaveLength(3);
    expect(roots.map((r) => r[2]!.includes('hidden=""'))).toEqual([true, false, false]);
    expect(new Set(roots.map((r) => r[1])).size).toBe(1); // identical classes: one structure for hidden, visible and neighbour
    expect(out).toMatch(/<div class="erp-form-tracks"><label/); // the first field is a direct child of the grid, no wrapper
    expect(out).not.toMatch(/<div hidden/);
  });
  it('a section is still a native fieldset with a legend', () => {
    expect(html(createElement(FormSection, { title: 'Tax details' }, 'x'))).toMatch(/<fieldset[^>]*><legend[^>]*>Tax details<\/legend>/);
  });
});

describe('T-691: a wrapper <div hidden> inside a FormGrid is a one-row grid item and breaks the row alignment', () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(n) ? [p] : [];
  });
  it('no file that uses FormGrid wraps a Field in <div hidden=...>; use <Field hidden={...}>', () => {
    // Only text INSIDE a FormGrid block counts: from each `<FormGrid` to the next `</FormGrid>`.
    const insideGrid = (t: string) => [...t.matchAll(/<FormGrid[\s\S]*?<\/FormGrid>/g)].map((m) => m[0]);
    const bad = walk('apps/erp/src').filter((f) => insideGrid(readFileSync(f, 'utf8')).some((s) => /<div hidden=/.test(s)));
    expect(bad).toEqual([]);
  });
});

describe('T-691: the CSS contract (sizes are rem; the grid answers its own container)', () => {
  const css = readFileSync('apps/erp/src/app/globals.css', 'utf8');
  const block = css.slice(css.indexOf('/* T-691 (Ian, 6 Dec 2026)'), css.indexOf('.erp-item-form {'));
  it('tracks come from container queries at 40rem and 56rem and the page cap is 72rem', () => {
    expect(block).toContain('@container (min-width: 40rem)');
    expect(block).toContain('@container (min-width: 56rem)');
    expect(block).toContain('--erp-cols: 4');
    expect(block).toContain('max-width: 72rem');
    expect(block).toContain('repeat(var(--erp-cols), minmax(0, 1fr))');
  });
  it('a field is a 3-row subgrid; a group is a row only between its floor (17rem / 18.5rem) and 40rem, else display: contents', () => {
    expect(block).toMatch(/\.erp-form-tracks \.erp-form-field \{[^}]*grid-template-rows: subgrid;[^}]*grid-row: span 3/);
    expect(block).toContain('.erp-field-group { display: contents; }');
    expect(block).toContain('@container (min-width: 17rem) and (max-width: 39.999rem)');
    expect(block).toContain('@container (min-width: 18.5rem) and (max-width: 39.999rem)');
  });
  it('a hidden field takes no track: the subgrid display is overridden for [hidden]', () => {
    expect(block).toContain('.erp-form-tracks .erp-form-field[hidden] { display: none; }');
  });
  it('no px width and no viewport media query inside the T-691 block', () => {
    expect(block).not.toMatch(/\b(?!1px)\d+px\b/);
    expect(block).not.toContain('@media');
  });
});

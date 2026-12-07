/**
 * T-691 S1 - the form-layout census. ONE implementation shared by the guard test
 * (`apps/erp/tests/t691-form-grid-guard.test.ts`) and the baseline writer (`npm run form-grid:baseline`).
 *
 * The rule (docs/RULES.md UI line, spec docs/tasks/691): a form is ONE grid of equal tracks (`FormGrid`); every field spans whole tracks
 * (S = 1, M = 2, L = row); no hand-set field widths; a phone row holds one field except a `FieldGroup` (2, or 3 tiny controls).
 *
 * A VIOLATION (ratcheted per area, only goes down):
 *   1. `className` on `<FormGrid` that hand-sets the tracks (`grid-cols-`, `col-span-`, `grid-template`).
 *   2. `grid-cols-` / `grid-template-columns` / `flex-wrap` on an element that holds `<Field` / `<Input` / `<Select` / `<Textarea` / `<label`,
 *      in a file that has a form (`<form`, `CheckedForm`, `FormModal`, `EditDialog`), outside a `FormGrid`.
 *   3. `w-<n>` / `w-[..]` / `min-w-[..]` / `max-w-*` (not `w-full`, `min-w-0`) on an `Input` / `Select` / `Textarea` / `PhotoUpload` inside a `<Field`.
 *   4. Two or more `<Field` outside any `FormGrid` in one file (a loose `space-y-*` stack).
 *   5. A `FieldGroup` with fewer than 2 or more than 3 `Field` children, or a triple whose `Field` is not marked `tiny`.
 * HYGIENE (counted, not a violation): an explicit `layout=` on a `FormGrid`, which is now an ignored alias.
 *
 * Escape: a line containing `form-grid-ok: <reason>` is skipped. A bare `form-grid-ok` (no reason) is itself a violation.
 * Permanent allowlist: print documents and the clock kiosk. POS is not allowlisted; it escapes with `form-grid-ok: v1 copy` (swept last).
 *
 * CLI:  node scripts/form-grid-census.mjs            print the per-area table
 *       node scripts/form-grid-census.mjs --files    + every violation with file:line
 *       node scripts/form-grid-census.mjs --write    rewrite apps/erp/tests/t691-form-grid-baseline.json (refuses to RAISE an area)
 * (The baseline is `t691-...` because `form-grid-baseline.json` already belongs to the T-384 full-width guard.)
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AREA_NAMES, areaOf } from './spacing-census.mjs';

export { AREA_NAMES, areaOf };
const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, '..');
export const BASELINE_PATH = join(REPO, 'apps', 'erp', 'tests', 't691-form-grid-baseline.json');
const ERP = 'apps/erp/src';

const EXEMPT = [
  (p) => p === `${ERP}/components/documents/DocumentDoc.tsx`,
  (p) => /^apps\/erp\/src\/app\/.*\/print\//.test(p) || /^apps\/erp\/src\/app\/print\//.test(p),
  (p) => p.startsWith(`${ERP}/app/clock/`),
  (p) => p === `${ERP}/components/ui/FormGrid.tsx`,
];

const FORM_FILE = /<form\b|CheckedForm|FormModal|EditDialog/;
const TRACK_CLASS = /(?<![\w-])(?:[a-z0-9[\]&_>-]+:)*(?:grid-cols-|col-span-|grid-template)/;
const LAYOUT_CLASS = /grid-cols-|grid-template-columns|flex-wrap/;
const CONTROL_CLASS = /(?<![\w-])(?:[a-z0-9-]+:)*(?:w-(?:\d|\[)|min-w-\[|max-w-)/;
const FIELD_OPEN = /<Field(?![A-Za-z])/g;
const count = (s, re) => (s.match(re) ?? []).length;
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** Scan one file's text. Returns violations {line, rule, text}, hygiene {line}, and bare escapes (line numbers). */
export function scanSource(text, relPath = '') {
  const out = { violations: [], hygiene: [], bare: [] };
  const lines = text.split('\n');
  const escaped = new Set();
  lines.forEach((l, i) => {
    if (!/form-grid-ok/.test(l)) return;
    if (/form-grid-ok:\s*\S/.test(l)) escaped.add(i + 1);
    else out.bare.push(i + 1);
  });
  const add = (line, rule) => { if (!escaped.has(line)) out.violations.push({ line, rule, text: (lines[line - 1] ?? '').trim().slice(0, 120) }); };
  if (EXEMPT.some((t) => t(relPath))) return out;

  // 1 + hygiene: the FormGrid opening tags.
  for (const m of text.matchAll(/<FormGrid\b((?:[^>{]|\{[^}]*\})*)>/g)) {
    const line = lineOf(text, m.index);
    const attrs = m[1];
    if (/\blayout=/.test(attrs) && !escaped.has(line)) out.hygiene.push({ line });
    const cls = /className=(?:"([^"]*)"|\{`([^`]*)`\}|\{"([^"]*)"\})/.exec(attrs);
    if (cls && TRACK_CLASS.test(cls[1] ?? cls[2] ?? cls[3] ?? '')) add(line, 1);
  }

  const isForm = FORM_FILE.test(text);
  let grid = 0;
  let field = 0;
  const loose = [];
  lines.forEach((l, i) => {
    const n = i + 1;
    // 2: a hand layout around controls, outside any FormGrid.
    if (isForm && grid === 0 && !/<FormGrid\b/.test(l) && !/<(p|span|h[1-6]|a|button|li)\b/.test(l) && LAYOUT_CLASS.test(l)) {
      const near = lines.slice(i, i + 14).join('\n');
      if (/<Field(?![A-Za-z])|<Input\b|<Select\b|<Textarea\b|<label\b/.test(near)) add(n, 2);
    }
    // 3: a hand width on a control inside a Field (the tag may run over a few lines).
    if (field > 0 || /<Field(?![A-Za-z])/.test(l)) {
      const tagAt = l.search(/<(Input|Select|Textarea|PhotoUpload)\b/);
      if (tagAt >= 0) {
        const seg = lines.slice(i, i + 6).join(' ').slice(tagAt);
        const tag = /^<[A-Za-z]+\b(?:[^>{]|\{[^}]*\})*>/.exec(seg)?.[0] ?? seg;
        const cls = /className=(?:"([^"]*)"|\{`([^`]*)`\})/.exec(tag);
        const value = cls ? (cls[1] ?? cls[2] ?? '') : '';
        if (CONTROL_CLASS.test(value)) add(n, 3);
      }
    }
    // 4: a loose Field outside any FormGrid.
    if (grid === 0) for (let k = count(l, FIELD_OPEN); k > 0; k -= 1) loose.push(n);
    grid += count(l, /<FormGrid\b/g) - count(l, /<\/FormGrid>/g);
    field += count(l, FIELD_OPEN) - count(l, /<\/Field>/g);
  });
  if (loose.length >= 2) for (const n of loose) add(n, 4);

  // 5: a FieldGroup of 2 or 3, and a tiny triple.
  for (const m of text.matchAll(/<FieldGroup\b[^>]*>([\s\S]*?)<\/FieldGroup>/g)) {
    const line = lineOf(text, m.index);
    const tags = [...m[1].matchAll(/<Field(?![A-Za-z])((?:[^>{]|\{[^}]*\})*)>/g)];
    if (tags.length < 2 || tags.length > 3) add(line, 5);
    else if (tags.length === 3 && tags.some((t) => !/\btiny\b/.test(t[1]))) add(line, 5);
  }
  return out;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) yield* walk(p);
    else if (name.endsWith('.tsx')) yield p;
  }
}

/** Scan apps/erp/src. Returns per-area totals plus the per-file hits. */
export function scanAll() {
  const areas = Object.fromEntries(AREA_NAMES.map((n) => [n, { violations: 0, hygiene: 0, files: new Map() }]));
  const bare = [];
  const root = join(REPO, ERP);
  if (!existsSync(root)) return { areas, bare };
  for (const abs of walk(root)) {
    const rel = relative(REPO, abs).split(sep).join('/');
    const r = scanSource(readFileSync(abs, 'utf8'), rel);
    for (const b of r.bare) bare.push({ file: rel, line: b });
    const a = areas[areaOf(rel)];
    a.violations += r.violations.length;
    a.hygiene += r.hygiene.length;
    if (r.violations.length) a.files.set(rel, r.violations);
  }
  return { areas, bare };
}

export function readBaseline() {
  return JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const world = scanAll();
  const show = process.argv.includes('--files');
  let tv = 0;
  let th = 0;
  for (const name of AREA_NAMES) {
    const a = world.areas[name];
    tv += a.violations;
    th += a.hygiene;
    console.log(`${name.padEnd(10)} violations ${String(a.violations).padStart(4)}  layout= ${String(a.hygiene).padStart(4)}`);
    if (show) for (const [f, hs] of a.files) for (const h of hs) console.log(`    ${f}:${h.line}  [${h.rule}] ${h.text}`);
  }
  console.log(`TOTAL      violations ${String(tv).padStart(4)}  layout= ${String(th).padStart(4)}`);
  if (world.bare.length) console.log(`BARE form-grid-ok: ${world.bare.map((b) => `${b.file}:${b.line}`).join(', ')}`);
  if (process.argv.includes('--write')) {
    const prev = existsSync(BASELINE_PATH) ? readBaseline().areas : null;
    const areas = {};
    for (const name of AREA_NAMES) {
      const a = world.areas[name];
      if (prev?.[name] && (a.violations > prev[name].violations || a.hygiene > prev[name].hygiene)) {
        console.error(`refusing to RAISE ${name}: baseline ${prev[name].violations}/${prev[name].hygiene}, now ${a.violations}/${a.hygiene}`);
        process.exit(1);
      }
      areas[name] = { violations: a.violations, hygiene: a.hygiene };
    }
    writeFileSync(BASELINE_PATH, `${JSON.stringify({ areas }, null, 2)}\n`);
    console.log(`wrote ${relative(REPO, BASELINE_PATH)}`);
  }
}

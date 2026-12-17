/**
 * T-687 — the spacing census. ONE implementation shared by the guard test
 * (`apps/erp/tests/t687-spacing-scale-guard.test.ts`) and the baseline writer (`npm run spacing:baseline`).
 *
 * The rule (docs/RULES.md UI line, spec docs/tasks/687): spacing is 8 / 16 / 32 px = Tailwind steps 2 / 4 / 8.
 *   scale     {0, 2, 4, 8, auto}      — allowed everywhere
 *   hairline  {px, 0.5, 1}            — 4px: badge interior, title-to-caption, optical nudge. Ratcheted no-increase only.
 *   off       everything else, and any `[..]` arbitrary value that is not `env(..)` / `var(..)`
 * Raw CSS `padding/margin/gap` declarations: allowed 0 / 0.5rem / 1rem / 2rem / 8px / 16px / 32px, hairline 0.25rem / 1px / 2px / 4px.
 *
 * Escape: a line containing `spacing-ok: <reason>` is skipped. A bare `spacing-ok` (no reason) is itself a violation.
 * Comments inside class strings are counted (harmless: they ratchet like everything else).
 *
 * CLI:  node scripts/spacing-census.mjs            print the per-area table
 *       node scripts/spacing-census.mjs --files    + every off-scale hit with file:line
 *       node scripts/spacing-census.mjs --write    rewrite apps/erp/tests/spacing-baseline.json (refuses to RAISE an area)
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, '..');
export const BASELINE_PATH = join(REPO, 'apps', 'erp', 'tests', 'spacing-baseline.json');

const ERP = 'apps/erp/src';
const CUSTOMER = 'apps/customer/src';

/** Permanent allowlist (exempt files): print documents, the clock kiosk, and (BOSS ruling 5 Dec 2026) dashboard + staff. */
const EXEMPT = [
  (p) => p === `${ERP}/components/documents/DocumentDoc.tsx`,
  (p) => /^apps\/erp\/src\/app\/.*\/print\//.test(p) || /^apps\/erp\/src\/app\/print\//.test(p),
  (p) => p.startsWith(`${ERP}/app/clock/`),
  (p) => p.startsWith(`${ERP}/app/dashboard/`) || p.startsWith(`${ERP}/components/dashboard/`),
  (p) => p.startsWith(`${ERP}/app/staff/`),
];

const appDirs = (names) => (p) => names.some((n) => p.startsWith(`${ERP}/app/${n}/`) || p === `${ERP}/app/${n}`);
const compDirs = (names) => (p) => names.some((n) => p.startsWith(`${ERP}/components/${n}/`));

/** Ordered: first match wins; anything unmatched under apps/erp/src is `shared`. */
export const AREAS = [
  ['customer', (p) => p.startsWith(`${CUSTOMER}/`)],
  ['kit', (p) => compDirs(['ui', 'shell', 'forms', 'feedback'])(p) || p === `${ERP}/app/globals.css`],
  ['reports', (p) => appDirs(['reports', 'findings'])(p) || compDirs(['reports'])(p)],
  ['pos', appDirs(['pos', 'pos-reservations'])],
  ['menu', appDirs(['menu', 'prices'])],
  ['daily', appDirs(['sales-days', 'till', 'channel-settlements', 'wastage', 'remittance', 'ap', 'expenses', 'cash-requests', 'inbox', 'kitchen'])],
  ['people', appDirs(['attendance', 'documents', 'payroll', 'statutory-discounts'])],
  ['inventory', appDirs(['inventory', 'commissary', 'items'])],
  ['money', appDirs(['money-accounts', 'money-transfers', 'loans', 'prepaid', 'fixed-assets', 'liabilities', 'owners', 'budgets', 'service-charge', 'opening-balances'])],
  ['trade', appDirs(['customers', 'trade', 'franchise'])],
  ['setup', appDirs(['settings', 'admin', 'setup', 'tablet-setup', 'sign-in', 'dev', 'files', 'copy-from-store'])],
];
export const AREA_NAMES = [...AREAS.map((a) => a[0]), 'shared'];

export function areaOf(p) {
  for (const [name, test] of AREAS) if (test(p)) return name;
  return 'shared';
}

const FAMILIES = 'gap-x|gap-y|gap|space-x|space-y|px|py|pt|pb|pl|pr|p|mx|my|mt|mb|ml|mr|m';
// `md:px-3`, `[&>td]:px-3`, `-mt-3`: the variant prefix is ignored, the family-value part is what is classified.
export const CLASS_RE = new RegExp(`(?<![A-Za-z0-9_])-?(${FAMILIES})-(\\[[^\\]\\s]+\\]|\\d+(?:\\.\\d+)?|px|auto)(?![A-Za-z0-9_.\\-])`, 'g');

const SCALE = new Set(['0', '2', '4', '8', 'auto']);
const HAIRLINE = new Set(['px', '0.5', '1']);

export function classifyValue(v) {
  if (v.startsWith('[')) return /env\(|var\(/.test(v) ? 'scale' : 'off';
  if (SCALE.has(v)) return 'scale';
  if (HAIRLINE.has(v)) return 'hairline';
  return 'off';
}

const CSS_ALLOWED = new Set(['0', '0.5rem', '1rem', '2rem', '8px', '16px', '32px']);
const CSS_HAIRLINE = new Set(['0.25rem', '1px', '2px', '4px']);
const norm = (s) => s.replace(/^-/, '').replace(/^\./, '0.').replace(/^0+(?=\d)/, '');

export function classifyCssLength(tok) {
  const t = norm(tok.trim().toLowerCase());
  if (CSS_ALLOWED.has(t)) return 'scale';
  if (CSS_HAIRLINE.has(t)) return 'hairline';
  return 'off';
}

const DECL_RE = /(?:^|[;{\s])((?:padding|margin|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?)\s*:\s*([^;}]+)/g;
const LEN_RE = /(?<![\w.])-?(\d*\.?\d+)(rem|px)\b/g;

/** Classify one CSS file's spacing declarations. Returns [{line, text, kind}] for every length token found. */
export function scanCss(text) {
  const hits = [];
  const noComments = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const lineStarts = [0];
  for (let i = 0; i < noComments.length; i++) if (noComments[i] === '\n') lineStarts.push(i + 1);
  const lineAt = (idx) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  const lines = text.split('\n');
  for (const m of noComments.matchAll(DECL_RE)) {
    const line = lineAt(m.index + m[0].indexOf(m[1]));
    if (/spacing-ok:\s*\S/.test(lines[line - 1] ?? '')) continue;
    for (const l of m[2].matchAll(LEN_RE)) {
      const tok = `${l[1]}${l[2]}`;
      // a length that is 0 with a unit
      if (parseFloat(l[1]) === 0) continue;
      hits.push({ line, text: `${m[1]}: ${tok}`, kind: classifyCssLength(tok) });
    }
  }
  return hits;
}

/** Classify one source file's class tokens. Returns { hits: [{line, text, kind}], bare: [line] }. */
export function scanClasses(text) {
  const hits = [];
  const bare = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.includes('spacing-ok')) {
      if (/spacing-ok:\s*\S/.test(ln)) continue;
      bare.push(i + 1);
    }
    CLASS_RE.lastIndex = 0;
    for (const m of ln.matchAll(CLASS_RE)) {
      hits.push({ line: i + 1, text: m[0], kind: classifyValue(m[2]) });
    }
  }
  return { hits, bare };
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === '__tests__' || name === '.next') continue;
      walk(full, out);
    } else if (/\.(tsx?|css)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
}

/** Scan everything. Returns { areas: {name: {off, hairline, files: Map<file, [{line,text}]>}}, bare: [{file,line}] }. */
export function scanAll(repo = REPO) {
  const areas = Object.fromEntries(AREA_NAMES.map((n) => [n, { off: 0, hairline: 0, files: new Map() }]));
  const bare = [];
  const files = [];
  for (const root of [ERP, CUSTOMER]) {
    const abs = join(repo, root);
    if (existsSync(abs)) walk(abs, files);
  }
  for (const f of files) {
    const rel = relative(repo, f).split(sep).join('/');
    if (EXEMPT.some((t) => t(rel))) continue;
    const text = readFileSync(f, 'utf8');
    const area = areas[areaOf(rel)];
    const isCss = rel.endsWith('.css');
    const classScan = scanClasses(text);
    for (const b of classScan.bare) bare.push({ file: rel, line: b });
    const hits = isCss ? [...classScan.hits, ...scanCss(text)] : classScan.hits;
    for (const h of hits) {
      if (h.kind === 'off') {
        area.off++;
        if (!area.files.has(rel)) area.files.set(rel, []);
        area.files.get(rel).push({ line: h.line, text: h.text });
      } else if (h.kind === 'hairline') area.hairline++;
    }
  }
  return { areas, bare };
}

export function readBaseline() {
  return JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { areas, bare } = scanAll();
  const showFiles = process.argv.includes('--files');
  let off = 0, hair = 0;
  for (const n of AREA_NAMES) {
    const a = areas[n];
    off += a.off; hair += a.hairline;
    console.log(`${n.padEnd(10)} off ${String(a.off).padStart(5)}  hairline ${String(a.hairline).padStart(5)}`);
    if (showFiles) for (const [f, hs] of a.files) for (const h of hs) console.log(`    ${f}:${h.line}  ${h.text}`);
  }
  console.log(`${'TOTAL'.padEnd(10)} off ${String(off).padStart(5)}  hairline ${String(hair).padStart(5)}`);
  if (bare.length) console.log(`BARE spacing-ok (no reason): ${bare.map((b) => `${b.file}:${b.line}`).join(', ')}`);
  if (process.argv.includes('--write')) {
    const prev = existsSync(BASELINE_PATH) ? readBaseline().areas : null;
    const next = {};
    const raised = [];
    for (const n of AREA_NAMES) {
      next[n] = { off: areas[n].off, hairline: areas[n].hairline };
      if (prev && prev[n] && (next[n].off > prev[n].off || next[n].hairline > prev[n].hairline)) raised.push(n);
    }
    if (raised.length && !process.argv.includes('--force')) {
      console.error(`REFUSED: ${raised.join(', ')} is ABOVE its baseline. The ratchet only goes down: fix the spacing, do not raise the baseline.`);
      process.exit(1);
    }
    writeFileSync(BASELINE_PATH, JSON.stringify({ areas: next }, null, 2) + '\n');
    console.log('baseline written: ' + BASELINE_PATH);
  }
}

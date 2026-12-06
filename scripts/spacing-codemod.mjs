/**
 * T-687 — spacing codemod. Applies the role table (spec 1.1) to off-scale spacing classes, by class and LINE context.
 * Only rewrites where the context is unambiguous; everything else is written to `ambiguous.txt` (file:line  class  | line text)
 * for a human to read. Edits in place and preserves each file's own line endings. Never touches tests, comments-only lines or exempt files.
 *
 *   node scripts/spacing-codemod.mjs --area daily,people,shared [--dry] [--out ambiguous.txt]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, sep, join } from 'node:path';
import { REPO, CLASS_RE, classifyValue, scanAll, areaOf } from './spacing-census.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const areas = new Set(opt('--area', '').split(',').filter(Boolean));
const dry = args.includes('--dry');
const outPath = opt('--out', 'ambiguous.txt');

const SIMPLE = { '3.5': '4', '2.5': '2', '1.5': '2', '5': '4', '6': '4' }; // value -> value (deterministic, any family)
const CELL = /<(td|th|Td|Th|TableCell)\b|Td\b|Th\b/;
const CHIP = /rounded-full|\bbadge\b|<Badge|Chip|\bpill\b/i;
const CTRL = /<(input|select|textarea|button)\b|<Button\b|<Input\b|<Select\b/;
const FLEXROW = /\bflex\b/;

function decide(fam, val, line, neg) {
  if (neg) {
    // coupled negative margin: only when the same line carries the positive twin at the same value
    const twin = new RegExp(`(?<![-\w])p${fam.slice(1)}-${val}\b|(?<![-\w])p-${val}\b`);
    if (fam.startsWith('m') && twin.test(line)) return SIMPLE[val] ?? (val === '3' ? '4' : null);
    return null;
  }
  if (SIMPLE[val]) {
    // 5/6 on gap/space/margin-top-bottom are zone-ish: mt/mb-6 is a human call
    if (val === '6' && /^m[tb]$/.test(fam)) return null;
    return SIMPLE[val];
  }
  if (val !== '3') return null;
  switch (fam) {
    case 'px':
      if (CELL.test(line)) return '4';
      if (CHIP.test(line) || /text-xs/.test(line) && /rounded/.test(line)) return '2';
      return '4';
    case 'p':
      return '4';
    case 'pl': case 'pr': case 'pt': case 'pb': {
      if (/\bpx-3\b|\bp-3\b|\bpx-4\b|\bp-4\b/.test(line)) return /\bpx-3\b|\bp-3\b/.test(line) && (CHIP.test(line)) ? '2' : '4';
      return null;
    }
    case 'py':
      if (/min-h-/.test(line) || CTRL.test(line) || /<(a|Link)\b/.test(line)) return '2';
      return null;
    case 'gap': case 'gap-x': case 'gap-y':
      if (/\bgrid\b|flex-wrap/.test(line)) return '4';
      if (FLEXROW.test(line) && /items-center/.test(line)) return '2';
      return null;
    case 'space-y':
      if (/<(ul|ol|dl)\b/.test(line)) return '2';
      return null;
    default: return null; // mt/mb/ml/mr/mx/my/space-x
  }
}

const world = scanAll();
const ambiguous = [];
let changed = 0, files = 0;
for (const [name, a] of Object.entries(world.areas)) {
  if (!areas.has(name)) continue;
  for (const rel of a.files.keys()) {
    if (rel.endsWith('.css')) { ambiguous.push(`${rel}  (css: manual)`); continue; }
    const abs = join(REPO, rel);
    const text = readFileSync(abs, 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(eol);
    let touched = false;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (/^\s*(\/\/|\*|\/\*)/.test(ln) || /spacing-ok:\s*\S/.test(ln)) continue;
      CLASS_RE.lastIndex = 0;
      let out = '', last = 0;
      for (const m of ln.matchAll(CLASS_RE)) {
        if (classifyValue(m[2]) !== 'off') continue;
        const neg = m[0].startsWith('-');
        const to = m[2].startsWith('[') ? null : decide(m[1], m[2], ln, neg);
        if (to == null) { ambiguous.push(`${rel}:${i + 1}  ${m[0]}  | ${ln.trim().slice(0, 160)}`); continue; }
        const start = m.index + (neg ? 1 : 0);
        out += ln.slice(last, start) + `${m[1]}-${to}`;
        last = m.index + m[0].length; changed++;
      }
      if (last) { lines[i] = out + ln.slice(last); touched = true; }
    }
    if (touched) { files++; if (!dry) writeFileSync(abs, lines.join(eol)); }
  }
}
writeFileSync(outPath, ambiguous.join('\n') + '\n');
console.log(`${dry ? '[dry] ' : ''}rewrote ${changed} classes in ${files} files; ${ambiguous.length} ambiguous -> ${outPath}`);

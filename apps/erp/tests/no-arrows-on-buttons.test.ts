import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Ian, 6 Dec: no arrow glyph on a button or a button-like link. Guard for the sweep that removed
 * them. Scans apps/erp/src/**\/*.tsx with a simple regex (no JSX parser):
 *   - text inside <Button>…</Button> and <SubmitButton>…</SubmitButton>
 *   - text inside <Link>/<a> whose className literal contains "rounded" (a chip, pill or card)
 * Arrows in prose, comments, "A → B" text and error messages are not buttons and are not scanned.
 *
 * Mutant: put "Save →" back in any <Button> and this goes red.
 */

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '..', 'src');

const ARROW = /[→←↗↘›»➜➔⟶]|&rarr;|&larr;|&raquo;|&rsaquo;|&#8594;|&#8592;/;

// Breadcrumb separators are rendered as plain text between crumbs, not as a button label.
const ALLOWLIST: Record<string, string> = {
  'components/shell/Breadcrumbs.tsx': 'the › is a separator between crumbs, rendered as plain text',
};

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return tsxFiles(full);
    return name.endsWith('.tsx') ? [full] : [];
  });
}

function offenders(source: string): string[] {
  const hits: string[] = [];
  const line = (index: number) => source.slice(0, index).split('\n').length;
  const buttons = /<(Button|SubmitButton)\b[\s\S]*?>([\s\S]*?)<\/\1>/g;
  for (const m of source.matchAll(buttons)) {
    const label = m[2] ?? '';
    if (ARROW.test(label)) hits.push(`button, line ${line(m.index ?? 0)}: ${label.trim().slice(0, 80)}`);
  }
  const links = /<(Link|a)\b([\s\S]*?)>([\s\S]*?)<\/\1>/g;
  for (const m of source.matchAll(links)) {
    const cls = /className\s*=\s*(?:"([^"]*)"|\{`([^`]*)`\}|\{'([^']*)'\})/.exec(m[2] ?? '');
    const className = cls ? cls[1] ?? cls[2] ?? cls[3] ?? '' : '';
    if (/\brounded/.test(className) && ARROW.test(m[3] ?? "")) hits.push(`rounded link, line ${line(m.index ?? 0)}: ${(m[3] ?? "").trim().slice(0, 80)}`);
  }
  return hits;
}

describe('no arrows on buttons or button-like links (Ian, 6 Dec)', () => {
  it('no <Button>, <SubmitButton> or rounded <Link>/<a> label carries an arrow glyph', () => {
    const found: string[] = [];
    for (const file of tsxFiles(SRC)) {
      const rel = relative(SRC, file).split(sep).join('/');
      if (ALLOWLIST[rel]) continue;
      for (const hit of offenders(readFileSync(file, 'utf8'))) found.push(`${rel}: ${hit}`);
    }
    expect(found, found.join('\n')).toEqual([]);
  });

  // T-750: visible text too. Only JSX text nodes and label-like props (title, aria-label, label, placeholder, alt, heading,
  // description, hint, body) are checked; arrows in other strings, regexes and comments (any style) are fine.
  // Skipped: surfaces other lanes own (POS, clock, sign-in, setup, api, access-defaults, dashboard).
  const SKIPPED = /^(app\/(pos|clock|sign-in|setup|api|dashboard)\/|app\/admin\/access-defaults\/|components\/dashboard\/)/;
  const JSX_TEXT = new RegExp(`>[^<>{}]*(?:${ARROW.source})[^<>{}]*<`, 'g');
  const LABEL_PROP = new RegExp(`\\b(?:title|aria-label|label|placeholder|alt|heading|description|hint|body)=(?:["'\`{])[^\\n]*(?:${ARROW.source})`, 'g');
  function labelArrows(source: string): string[] {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
    return [...code.matchAll(JSX_TEXT), ...code.matchAll(LABEL_PROP)].map((m) => m[0].trim().slice(0, 80));
  }
  it('labelArrows catches an arrow in JSX text and in a label prop, not in a comment or a plain string', () => {
    expect(labelArrows('<b>Next \u2192</b>')).toHaveLength(1);
    expect(labelArrows('<A title="Go \u2192 there" />')).toHaveLength(1);
    expect(labelArrows('// a \u2192 b\n/* c \u2192 d */\nconst re = /\u2192/; const s = "x \u2192 y"; {/* e \u2192 f */}')).toEqual([]);
  });
  it('no screen file carries an arrow glyph in visible text (JSX text, titles, aria-labels, other label props)', () => {
    const found: string[] = [];
    for (const file of tsxFiles(SRC)) {
      const rel = relative(SRC, file).split(sep).join('/');
      if (ALLOWLIST[rel] || SKIPPED.test(rel)) continue;
      for (const hit of labelArrows(readFileSync(file, 'utf8'))) found.push(`${rel}: ${hit}`);
    }
    expect(found, found.join('\n')).toEqual([]);
  });

  it('the allowlist names only files that exist', () => {
    for (const rel of Object.keys(ALLOWLIST)) {
      expect(() => readFileSync(join(SRC, rel), 'utf8'), rel).not.toThrow();
    }
  });
});

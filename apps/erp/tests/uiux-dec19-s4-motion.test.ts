/**
 * UIUX Dec-19 S4 - quiet motion for page, dialog, press and hover (docs/tasks/uiux-dec19-shell-polish.md).
 *
 * Staff tool: short, transform and opacity only, and every new `animation`/`transition` rule in globals.css sits inside the
 * `@media (prefers-reduced-motion: no-preference)` block, so reduced motion gets the finished state with nothing moving.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button } from '../src/components/ui/Button';
import { LinkRow } from '../src/components/ui/Table';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '..', 'src');
const read = (...p: string[]) => readFileSync(resolve(src, ...p), 'utf8');
const css = read('app', 'globals.css');

/** The text of the (first) top-level no-preference block, braces matched, and the css with that block cut out. */
function split(source: string): { inside: string; outside: string } {
  const start = source.indexOf('@media (prefers-reduced-motion: no-preference)');
  let depth = 0;
  let end = start;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) {
      end = i;
      break;
    }
  }
  return { inside: source.slice(start, end), outside: source.slice(0, start) + source.slice(end) };
}
const { inside, outside } = split(css);

/** The new rules this slice adds: a selector marker, the keyframes it plays (if any). */
const NEW_RULES = [
  { marker: '.erp-page:not([data-view="dashboard"]):not([data-loading])', keyframes: 'erp-page-in' },
  { marker: '.erp-dialog[open]', keyframes: 'erp-dialog-in' },
  { marker: '.erp-dialog[open]::backdrop', keyframes: 'erp-backdrop-in' },
  { marker: '.erp-linkrow', keyframes: null },
  { marker: '.shell-sublist', keyframes: 'shell-sublist-in' },
] as const;

describe('motion lives only inside the no-preference block', () => {
  for (const rule of NEW_RULES) {
    it(`${rule.marker} is declared inside the block and nowhere outside it`, () => {
      expect(inside).toContain(rule.marker);
      // a rule head (`marker {`), not a mention inside another selector such as `html:has(.erp-dialog[open])`
      expect(outside).not.toMatch(new RegExp(`${rule.marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`));
      if (rule.keyframes) {
        expect(inside).toContain(`@keyframes ${rule.keyframes}`);
        expect(outside).not.toContain(rule.keyframes);
      }
    });
  }

  it('the new rules move only transform and opacity, and run 200ms or less', () => {
    const lines = inside.split('\n').filter((l) => NEW_RULES.some((r) => l.includes(r.marker) || (r.keyframes && l.includes(`@keyframes ${r.keyframes}`))));
    expect(lines.length).toBeGreaterThanOrEqual(NEW_RULES.length);
    for (const l of lines) {
      expect(l).not.toMatch(/\b(width|height|top|left|margin|padding)\s*:/);
      for (const ms of l.matchAll(/(\d+)ms/g)) expect(Number(ms[1])).toBeLessThanOrEqual(200);
    }
  });

  it('page 160ms, dialog and backdrop 140ms, row and sublist 120ms, none with a fill (the end state is the natural one)', () => {
    expect(inside).toMatch(/\.erp-page:not\(\[data-view="dashboard"\]\):not\(\[data-loading\]\)\s*\{[^}]*erp-page-in 160ms ease-out;/);
    expect(inside).toMatch(/\.erp-dialog\[open\]\s*\{[^}]*erp-dialog-in 140ms ease-out;/);
    expect(inside).toMatch(/\.erp-dialog\[open\]::backdrop\s*\{[^}]*erp-backdrop-in 140ms ease-out;/);
    expect(inside).toMatch(/\.erp-linkrow\s*\{[^}]*transition: background-color 120ms/);
    expect(inside).toMatch(/\.shell-sublist\s*\{[^}]*shell-sublist-in 120ms ease-out;/);
  });

  it('the page only rises: no opacity in its keyframes, so the real page never starts blank after the skeleton', () => {
    const line = inside.split('\n').find((l) => l.includes('@keyframes erp-page-in'));
    expect(line).toBeDefined();
    expect(line).toContain('translateY(4px)');
    expect(line).not.toContain('opacity');
  });

  it('the page rises 4px and the dialog scales from 0.98', () => {
    expect(inside).toMatch(/@keyframes erp-page-in\s*\{[^}]*translateY\(4px\)/);
    expect(inside).toMatch(/@keyframes erp-dialog-in\s*\{[^}]*scale\(0?\.98\)/);
  });
});

describe('shared Button press', () => {
  const classes = (html: string) => /class="([^"]*)"/.exec(html)![1]!.split(/\s+/);

  it('a words button eases its press, only when motion is allowed', () => {
    const c = classes(renderToStaticMarkup(createElement(Button, { icon: null }, 'Save')));
    expect(c).toContain('motion-safe:transition-transform');
    expect(c).toContain('motion-safe:active:scale-[0.98]');
  });

  it('the round icon button does too', () => {
    const c = classes(renderToStaticMarkup(createElement(Button, { icon: 'plus' }, 'Add')));
    expect(c).toContain('motion-safe:transition-transform');
    expect(c).toContain('motion-safe:active:scale-[0.98]');
  });
});

describe('table rows and sidebar sublist', () => {
  it('LinkRow carries the colour-transition class', () => {
    const html = renderToStaticMarkup(createElement('table', null, createElement('tbody', null, createElement(LinkRow, null))));
    expect(html).toContain('erp-linkrow');
  });

  it('the open sidebar group list carries the fade class', () => {
    expect(read('components', 'shell', 'SidebarNav.tsx')).toContain('shell-sublist');
  });
});

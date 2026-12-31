/**
 * T-690 / WO-34 — every Button always shows its words (with its icon in front when it has one).
 * No round icon-only buttons (`erp-icon-btn`) or black filled buttons (`bg-ink`) on `Button`.
 *   1. Short action words ("Save", "Edit", "+ Add row", "Cancel", ...) keep their visible words beside the icon;
 *   2. "apply" is not a filter; "Discard" / "Cancel agreement" are danger WORDS, never a plain close X;
 *   3. (static) zero `erp-icon-btn` references remain in `apps/erp/src`.
 * `.ts` + createElement on purpose (the unit project only picks up *.test.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button } from '../src/components/ui/Button';
import { actionIconFor } from '../src/components/ui/action-icons';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, '..', 'src');

const render = (children: unknown, props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(Button, props, children as never));
const isBareIcon = (html: string) => html.includes('erp-icon-btn');
const visibleText = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').trim();

describe('WO-34 / T-690 R1 — every button shows its word with its icon in front', () => {
  it('1–2 fixed words always show their visible text beside the icon (never bare icon, never bg-ink)', () => {
    for (const [w, shown] of [
      ['Save', 'Save'],
      ['Edit', 'Edit'],
      ['+ Add row', 'Add row'],
      ['Remove', 'Remove'],
      ['Cancel', 'Cancel'],
    ] as const) {
      const html = render(w);
      expect(isBareIcon(html), w).toBe(false);
      expect(html, w).toContain('<svg');
      expect(html, w).not.toContain('bg-ink');
      expect(visibleText(html), w).toBe(shown);
    }
    const del = render('Delete');
    expect(isBareIcon(del)).toBe(false);
    expect(del).toContain('<svg');
    expect(visibleText(del)).toBe('Delete');
  });
  it('longer words keep their text next to the icon', () => {
    for (const w of ['Approve early out', 'Create the missing month', 'Add an existing group', 'Show all the rows']) {
      const html = render(w);
      expect(isBareIcon(html), w).toBe(false);
      expect(visibleText(html), w).toBe(w);
    }
  });
  it('a quoted name or a number keeps its text even when short', () => {
    for (const w of ['Keep “Coke”', 'Approve 3', 'Keep "Rice"']) {
      const html = render(w);
      expect(isBareIcon(html), w).toBe(false);
      expect(visibleText(html)).toContain(w);
    }
  });
  it('a template (children in several parts) keeps its text', () => {
    const html = render(['Approve ', 'Maria']);
    expect(isBareIcon(html)).toBe(false);
    expect(visibleText(html)).toBe('Approve Maria');
  });
  it('"apply" is not a filter; "Apply filters" / "Filter" still are', () => {
    expect(actionIconFor('Apply Cashier to every store')).toBeNull();
    expect(actionIconFor('Apply to every store')).toBeNull();
    expect(actionIconFor('Apply filters')).toBe('filter');
    expect(actionIconFor('Filter')).toBe('filter');
  });
  it('"Set …" is not an edit', () => {
    for (const w of ['Set tablet', 'Set rate', 'Set stock rule']) {
      expect(actionIconFor(w), w).toBeNull();
      expect(isBareIcon(render(w)), w).toBe(false);
    }
  });
  it('Discard / Cancel agreement are worded danger buttons, never a bare close X', () => {
    for (const w of ['Discard', 'Cancel agreement']) {
      const html = render(w);
      expect(isBareIcon(html), w).toBe(false);
      expect(visibleText(html), w).toBe(w);
      expect(html, w).toContain('border-danger');
    }
    const cancel = render('Cancel');
    expect(isBareIcon(cancel), 'a dialog Cancel shows its close icon and its word').toBe(false);
    expect(visibleText(cancel)).toBe('Cancel');
    expect(cancel).toContain('border-surface-border');
    expect(cancel).toContain('bg-surface');
  });
});

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sourceFiles(p);
    else if (p.endsWith('.ts') || p.endsWith('.tsx') || p.endsWith('.css')) yield p;
  }
}

describe('WO-34 — no erp-icon-btn class remains in apps/erp/src', () => {
  it('the scan found source files (not vacuous) and zero erp-icon-btn occurrences', () => {
    const files = [...sourceFiles(srcRoot)];
    expect(files.length).toBeGreaterThan(200);
    const hits = files
      .filter((f) => readFileSync(f, 'utf8').includes('erp-icon-btn'))
      .map((f) => relative(srcRoot, f).replace(/\\/g, '/'));
    expect(hits).toEqual([]);
  });
});

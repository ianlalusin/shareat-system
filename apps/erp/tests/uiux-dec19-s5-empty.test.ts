/**
 * UIUX Dec-19 S5 — EmptyRow / EmptyNote render, and the ratchet on hand-written empty table cells.
 * Ratchet: files under src/app (POS excluded) with a `<td|Td colSpan=...>` holding only plain text; count may only go down.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EmptyNote, EmptyRow } from '../src/components/ui';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..', 'src', 'app');
const R = (c: unknown, p: Record<string, unknown>, kids: string) => renderToStaticMarkup(createElement(c as never, p as never, kids));

describe('EmptyRow', () => {
  it('is one row, one cell spanning the table, muted text', () => {
    const html = R(EmptyRow, { colSpan: 5 }, 'No invoices yet.');
    expect(html).toMatch(/^<tr><td [^>]*colSpan="5"[^>]*>/i);
    expect(html).toContain('text-muted');
    expect(html).toContain('No invoices yet.');
  });
  it('puts the action inline after the text, and draws no picture', () => {
    const html = renderToStaticMarkup(createElement(EmptyRow as never, { colSpan: 2, action: createElement('a', { href: '/x' }, 'Add') } as never, 'None.'));
    expect(html.indexOf('None.')).toBeLessThan(html.indexOf('<a href="/x">Add</a>'));
    expect(html).not.toContain('<svg');
  });
});

describe('EmptyNote', () => {
  it('is a small muted paragraph', () => {
    expect(R(EmptyNote, {}, 'Nothing open.')).toBe('<p class="text-sm text-muted">Nothing open.</p>');
  });
  it('puts the action inline after the text', () => {
    const html = renderToStaticMarkup(createElement(EmptyNote as never, { action: createElement('a', { href: '/x' }, 'Add') } as never, 'None.'));
    expect(html.indexOf('None.')).toBeLessThan(html.indexOf('<a href="/x">Add</a>'));
  });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'pos' && dir === appDir ? [] : sourceFiles(p);
    return e.name.endsWith('.tsx') ? [p] : [];
  });
}

describe('ratchet: hand-written empty table cells', () => {
  it('the count of files with a text-only <td colSpan> never goes up', () => {
    const baseline = JSON.parse(readFileSync(path.join(here, 'uiux-dec19-s5-empty-baseline.json'), 'utf8')) as { files: number };
    const re = /<(?:td|Td)\b[^>]*\bcolSpan=[^>]*>\s*[^<>{}\s][^<>{}]*<\/(?:td|Td)>/;
    const hits = sourceFiles(appDir).filter((f) => re.test(readFileSync(f, 'utf8')));
    expect(hits.length, `use EmptyRow; files: ${hits.join(', ')}`).toBeLessThanOrEqual(baseline.files);
  });
});

/**
 * T-767 S5 (Ian, 20 Dec 2026): the common row actions are icon buttons with their name on hover, focus and long-press: view, edit, approve, receive, print, copy, history
 * (and ⋯, which RowActions draws). Button's word-to-icon map does the work; this holds the eight words and the two new glyphs (history, receive).
 * Rules kept (T-690): only 1-2 fixed words become a bare icon, danger words keep their words, a primary button keeps its words beside the icon.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button } from '../src/components/ui/Button';
import { ActionIcon, actionIconFor } from '../src/components/ui/action-icons';

const render = (words: string, props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(Button, props, words));
const app = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
const read = (rel: string) => readFileSync(join(app, rel), 'utf8').replace(/\r\n/g, '\n');

const EIGHT: readonly (readonly [string, string])[] = [
  ['View', 'eye'],
  ['Open', 'eye'],
  ['Edit', 'edit'],
  ['Approve', 'thumbsUp'],
  ['Receive', 'receive'],
  ['Print', 'print'],
  ['Copy', 'copy'],
  ['History', 'history'],
];

describe('T-767 S5: the common row words map to an icon', () => {
  it.each(EIGHT)('%s -> %s', (word, icon) => expect(actionIconFor(word)).toBe(icon));

  it.each(EIGHT)('%s renders as a bare icon button named by its words (aria-label + data-tip)', (word) => {
    const html = render(word);
    expect(html).toContain('erp-icon-btn');
    expect(html).toContain(`aria-label="${word}"`);
    expect(html).toContain(`data-tip="${word}"`);
    expect(html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').trim()).toBe('');
  });

  it('keeps T-690: a long label, a number or a primary button keep their words; a danger word is never a bare icon', () => {
    for (const w of ['Receive all the goods', 'Receive 3', 'History of the item today']) expect(render(w), w).not.toContain('erp-icon-btn');
    expect(render('Receive', { variant: 'primary' })).not.toContain('erp-icon-btn');
    expect(render('Receive', { variant: 'danger' })).not.toContain('erp-icon-btn');
    expect(render('Discard')).not.toContain('erp-icon-btn');
  });

  it('the new glyphs are drawn in the same line-art idiom (24 box, stroke 1.75, round caps)', () => {
    for (const name of ['history', 'receive'] as const) {
      const svg = renderToStaticMarkup(createElement(ActionIcon, { name }));
      expect(svg, name).toContain('viewBox="0 0 24 24"');
      expect(svg, name).toContain('stroke-width="1.75"');
      expect(svg, name).toContain('stroke-linecap="round"');
      expect(svg, name).toMatch(/<path d="M/);
    }
    expect(renderToStaticMarkup(createElement(ActionIcon, { name: 'history' }))).not.toBe(renderToStaticMarkup(createElement(ActionIcon, { name: 'receive' })));
  });

  it('Receive and History are not borrowed by another word', () => {
    expect(actionIconFor('Receivables')).toBeNull();
    expect(actionIconFor('Historical rates')).toBeNull();
  });
});

describe('T-767 S5: row actions that said icon={null} for one of the eight words now show the icon', () => {
  it.each([
    ['inventory/transfers/page.tsx', /<SubmitButton variant="secondary" icon=\{null\}>\s*Receive/],
    ['payroll/rates/page.tsx', /icon=\{null\}>\s*Approve/],
    ['menu/EditPackageWindow.tsx', /icon=\{null\}[^>]*>\s*Edit\s*<\/Button>/],
    ['menu/RefillControls.tsx', /icon=\{null\}[^>]*>\s*Edit\s*<\/Button>/],
    ['menu/HoursTab.tsx', /trigger="Edit" triggerIcon=\{null\}/],
    ['menu/DaypartsSection.tsx', /trigger="Edit" triggerIcon=\{null\}/],
  ])('%s no longer opts out', (file, optOut) => expect(read(file)).not.toMatch(optOut));
});

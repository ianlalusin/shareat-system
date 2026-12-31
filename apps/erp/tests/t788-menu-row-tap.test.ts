/**
 * T-788 A - a menu list row opens its record from anywhere on it. Static reads only: the real proof is the browser measurement in docs/tasks/788-menu-row-tap.md.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MenuRow } from '../src/components/ui/MenuRow';
import { RowNameLink } from '../src/components/ui/RowActions';
import { ROW_LINK_STRETCH } from '../src/components/ui/Table';

const src = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (rel: string) => readFileSync(resolve(src, rel), 'utf8');

describe('T-788 MenuRow and RowNameLink', () => {
  const row = renderToStaticMarkup(createElement(MenuRow, { grid: 'g', children: 'x' }));
  const link = renderToStaticMarkup(createElement(RowNameLink, { id: 'i', href: '/menu/items/i', children: 'Name' }));

  it('the row is the containing block and marked [kills: every tap opens the last row]', () => {
    expect(row).toContain('data-menu-row');
    expect(row).toMatch(/class="relative /);
  });
  it('hover and focus show only on a row that has a link [kills: a dead row looks tappable]', () => {
    expect(row).toContain('has-[[data-row-link]]:hover:bg-canvas');
    expect(row).toContain('has-[[data-row-link]]:focus-within:bg-canvas');
  });
  it('the name link is stretched and keeps its 44px phone height', () => {
    expect(link).toContain('data-row-link');
    expect(link).toContain(ROW_LINK_STRETCH.replace(/'/g, '&#x27;'));
    expect(link).toContain('min-h-11');
  });
  it('the store list uses the same row and one stretched link', () => {
    const s = read('app/menu/stores/[storeId]/page.tsx');
    expect(s).toMatch(/<li[^>]*data-menu-row=""[^>]*MENU_ROW_TAP/);
    expect(s.split('data-row-link').length - 1).toBe(1);
    expect(s).toContain('${ROW_LINK_STRETCH}');
  });
  it('a category row is not a menu row: its name is a button and nothing is stretched over it (T-794) [kills: a tap on the row opening an item]', () => {
    const s = read('app/menu/CategoryList.tsx');
    expect(s).toContain('aria-expanded={open}');
    expect(s).not.toMatch(/data-menu-row|data-row-link|ROW_LINK_STRETCH/);
  });
  it('controls in a menu row are lifted above the link, in a layer a utility can override [kills: a switch that navigates]', () => {
    const css = read('app/globals.css');
    const at = css.indexOf('[data-menu-row] :is(');
    expect(at).toBeGreaterThan(-1);
    const rule = css.slice(at, css.indexOf('}', at));
    for (const part of ['a[href]:not([data-row-link])', 'button', 'input', 'select', 'textarea', 'label', 'summary', '[data-row-tip]', 'details > :not(summary)', ':not(dialog *)']) expect(rule).toContain(part);
    expect(rule).toContain('position: relative');
    expect(rule).toContain('z-index: 10');
    expect(css.lastIndexOf('@layer components', at)).toBeGreaterThan(-1);
  });
});

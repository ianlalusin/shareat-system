import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ShareatIcon, ShareatIconDefs, type ShareatIconName } from '../src/components/ui/ShareatIcon';
import { ThemeToggle } from '../src/components/shell/ThemeToggle';
import { THEME_COOKIE_MAX_AGE } from '../src/components/shell/theme-state';
import { GROUP_ICONS } from '../src/components/shell/icons';

const ALL_ICONS: ShareatIconName[] = [
  'today',
  'expenses',
  'ledger',
  'sales',
  'inventory',
  'commissary',
  'pos',
  'staff',
  'spark',
  'store',
  'peso',
  'bell',
  'clock',
  'system',
  'menu',
  'trade',
  'setup',
];

describe('Phase 1 ERP redesign — ShareatIcon', () => {
  it('ShareatIconDefs defines explicit hex gradients for both themes', () => {
    const html = renderToStaticMarkup(h(ShareatIconDefs));
    expect(html).toContain('id="se-grad-light"');
    expect(html).toContain('id="se-grad-dark"');
    expect(html).not.toContain('var(--');
    expect(html).not.toContain('<use');
  });

  it('every ShareatIcon renders inline outline geometry with no <use> or enclosing fill', () => {
    for (const name of ALL_ICONS) {
      const html = renderToStaticMarkup(h(ShareatIcon, { name }));
      expect(html, name).toContain('se-icon');
      expect(html, name).toContain('aria-hidden="true"');
      expect(html, name).not.toContain('<use');
      expect(html, name).toMatch(/<(path|circle)\b/);
    }
  });

  it('GROUP_ICONS uses ShareatIcon across all 8 sidebar groups', () => {
    for (const [key, Comp] of Object.entries(GROUP_ICONS)) {
      const html = renderToStaticMarkup(h(Comp, { className: 'h-4 w-4' }));
      expect(html, key).toContain('se-icon');
    }
  });
});

describe('Phase 1 ERP redesign — ThemeToggle & circular View Transition', () => {
  it('renders an accessible button for both initial themes', () => {
    expect(renderToStaticMarkup(h(ThemeToggle, { initial: 'light' }))).toContain('Switch to dark mode');
    expect(renderToStaticMarkup(h(ThemeToggle, { initial: 'dark' }))).toContain('Switch to light mode');
    expect(THEME_COOKIE_MAX_AGE).toBe(60 * 60 * 24 * 365);
  });

  it('uses startViewTransition with clipPath circle reveal and reduced-motion guard', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'components', 'shell', 'ThemeToggle.tsx'), 'utf8');
    expect(src).toContain('startViewTransition');
    expect(src).toContain('circle(');
    expect(src).toContain('prefers-reduced-motion: reduce');
    expect(src).toContain('writeThemeCookie');
  });
});

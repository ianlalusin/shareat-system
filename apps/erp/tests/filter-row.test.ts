/**
 * FilterRow — the shared filter-row wrapper (T-241, docs/tasks/241-filter-row-component.md).
 *
 * ⚠️ `.ts`, not `.tsx`, on purpose: the unit project's include glob (`vitest.config.mts`) is
 * `apps/**\/*.test.ts` — no `.tsx` variant. A `.test.tsx` here would match nothing and pass
 * silently, exactly the shape of `reference_vitest_integration_globs_skip_apps`. `createElement`
 * calls stand in for JSX so this file never needs JSX syntax or a `.tsx` extension.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FilterRow } from '../src/components/FilterRow';

describe('FilterRow — the shared filter-row wrapper', () => {
  it('renders a GET form carrying its children', () => {
    const html = renderToStaticMarkup(
      createElement(FilterRow, {
        children: createElement('input', { name: 'store', defaultValue: 'x' }),
      }),
    );
    expect(html).toContain('<form method="get"');
    expect(html).toContain('name="store"');
  });

  it('defaults the submit label to a VISIBLE "Show" — 24 of 26 rows migrated pass nothing here', () => {
    const html = renderToStaticMarkup(createElement(FilterRow, { children: null }));
    // T-568: a filter is applied by a word. The old icon-only eye could not be told from a view toggle.
    expect(html).toContain('>Show</button>');
    expect(html).not.toContain('erp-icon-btn');
    expect(html).not.toContain('data-tip="Show"');
  });

  it('accepts a custom submit label — staff/hire is the one caller passing "Search"', () => {
    const html = renderToStaticMarkup(
      createElement(FilterRow, { submitLabel: 'Search', children: null }),
    );
    expect(html).toContain('>Search</button>');
    expect(html).not.toContain('>Show</button>');
  });

  it('appends a passed className to the fixed layout classes rather than replacing them', () => {
    const html = renderToStaticMarkup(
      createElement(FilterRow, { className: 'mt-6', children: null }),
    );
    expect(html).toMatch(/class="flex flex-wrap items-end gap-4 gap-y-2 mt-6"/);
  });

  it('leaves no trailing space in the class attribute when no className is passed', () => {
    const html = renderToStaticMarkup(createElement(FilterRow, { children: null }));
    expect(html).toMatch(/class="flex flex-wrap items-end gap-4 gap-y-2"/);
    expect(html).not.toContain('action=');
    expect(html).not.toContain('aria-label=');
  });

  it('passes optional action, ariaLabel, and trailing content on the same row', () => {
    const html = renderToStaticMarkup(
      createElement(FilterRow, {
        action: '/daily-review',
        ariaLabel: 'Filter feedback',
        trailing: createElement('a', { href: '/export' }, 'Download CSV'),
        children: null,
      }),
    );
    expect(html).toContain('action="/daily-review"');
    expect(html).toContain('aria-label="Filter feedback"');
    expect(html.indexOf('>Show</button>')).toBeLessThan(html.indexOf('Download CSV'));
  });
});

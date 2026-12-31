/**
 * DEF-754 (T-473): an icon Button keeps its accessible name when a caller passes `aria-label={undefined}`.
 * `.ts` + createElement on purpose: the unit project only picks up `apps/**\/*.test.ts` (see filter-row.test.ts).
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/ap',
  useSearchParams: () => new URLSearchParams(),
}));

import { Button } from '../src/components/ui/Button';
import { FormModal } from '../src/components/ui/Dialog';

describe('DEF-754 icon Button accessible name', () => {
  it('aria-label={undefined} leaves the button named by its visible word (WO-34)', () => {
    const html = renderToStaticMarkup(
      createElement(Button, { 'aria-label': undefined, children: '+ Log invoice' }),
    );
    expect(html).toMatch(/<\/svg>Log invoice<\/button>/);
    expect(html).not.toContain('aria-label=');
  });

  it('a button switched off with a reason keeps its name when aria-label is undefined', () => {
    const html = renderToStaticMarkup(
      createElement(Button, { 'aria-label': undefined, disabled: true, title: 'Pick a supplier first', children: '+ Log invoice' }),
    );
    expect(html).toContain('aria-label="Log invoice"');
    expect(html).toContain('aria-disabled="true"');
  });

  it('an explicit aria-label still wins', () => {
    const html = renderToStaticMarkup(
      createElement(Button, { 'aria-label': 'Add a supplier invoice', children: '+ Log invoice' }),
    );
    expect(html).toContain('aria-label="Add a supplier invoice"');
    expect(html).not.toContain('aria-label="Log invoice"');
  });

  it('FormModal with no triggerLabel renders a named trigger', () => {
    const html = renderToStaticMarkup(
      createElement(FormModal, { trigger: '+ Log invoice', title: 'Log invoice', children: null }),
    );
    // T-589 B4a: the trigger is primary, so the word is VISIBLE and is its name (no aria-label needed).
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*><svg[^>]*>.*?<\/svg>Log invoice<\/button>/);
  });
});

// Ian, 3 Dec 2026: ONE POS | ERP switch for both apps (replaces the sidebar "Back to POS" link and the POS bar's "ERP" button).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { AppSwitch } from '@/components/shell/AppSwitch';

const html = (p: Parameters<typeof AppSwitch>[0]) => renderToStaticMarkup(createElement(AppSwitch, p));
const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');

describe('AppSwitch', () => {
  it('ERP state: a group of two links, ERP is current, POS is not', () => {
    const h = html({ current: 'erp' });
    expect(h).toContain('role="group"');
    expect(h.match(/<a /g)).toHaveLength(2);
    expect(h).toMatch(/href="\/pos"[^>]*>POS/);
    expect(h).toMatch(/data-testid="app-switch-erp"[^>]*aria-current="page"/);
    expect(h).not.toMatch(/data-testid="app-switch-pos"[^>]*aria-current/);
  });
  it('POS state: POS is current, ERP links to the given landing', () => {
    const h = html({ current: 'pos', erpHref: '/cash-requests' });
    expect(h).toMatch(/data-testid="app-switch-pos"[^>]*aria-current="page"/);
    expect(h).not.toMatch(/data-testid="app-switch-erp"[^>]*aria-current/);
    expect(h).toContain('href="/cash-requests"');
    expect((h.match(/aria-current/g) ?? []).length).toBe(1);
  });
  it('44 px tap height and a visible focus ring on both segments', () => {
    const h = html({ current: 'erp' });
    expect((h.match(/min-h-11/g) ?? []).length).toBe(2);
    expect((h.match(/focus-visible:ring-2/g) ?? []).length).toBe(2);
  });
  it('menuItems marks both links for the roving menu; default does not', () => {
    expect((html({ current: 'pos', menuItems: true }).match(/data-menu-item/g) ?? []).length).toBe(2);
    expect(html({ current: 'pos' })).not.toContain('data-menu-item');
  });
});

describe('where it is wired', () => {
  it('the sidebar and drawer no longer carry a Back to POS link', () => {
    const s = src('components/shell/Sidebar.tsx');
    expect(s).not.toContain('BackToPosLink');
    expect(s).not.toContain('back-to-pos');
  });
  it('ERP top bar renders it only when allowed (same rule as backToPosVisible)', () => {
    const t = src('components/shell/TopBar.tsx');
    expect((t.match(/showAppSwitch \?/g) ?? []).length).toBe(2); // desktop bar + phone header
    expect(src('components/shell/AppShell.tsx')).toContain('showAppSwitch={backToPos}');
  });
  it('the POS bar uses the switch, gated by showErp, and the old ERP button is gone', () => {
    const p = src('app/pos/_shell/PosShell.tsx');
    expect(p).toContain('showErp ? <AppSwitch');
    expect(p).not.toMatch(/<a href=\{erpHref\} className="min-h-12/);
  });
});

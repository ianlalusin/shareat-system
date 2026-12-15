// @vitest-environment happy-dom
/**
 * T-674 batch 1 (Settings, look only). Three pieces carry behaviour: the "More" toggle of a business rule, the `?tab=` routing of the rule groups, and the Add dialogs
 * that hold the EXISTING add forms (same action, same fields). Each case says [kills: ...] the mutant it goes red on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; [k: string]: unknown }) => h('a', { href: p.href, className: p.className, 'aria-current': p['aria-current'] }, p.children as never) }));

import { MoreLine } from '../src/app/settings/business-rules/MoreLine';
import { Tabs } from '../src/components/ui';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: Array<() => void> = [];
afterEach(() => {
  for (const u of roots.splice(0)) u();
  document.body.innerHTML = '';
});

function mount(node: Parameters<ReturnType<typeof createRoot>['render']>[0]) {
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  act(() => root.render(node));
  roots.push(() => act(() => root.unmount()));
  return el;
}

describe('MoreLine - one muted line, "More" opens the whole text in place', () => {
  const text = 'Money from a platform is held back until the payout lands, then released to the till.';
  const render = () => mount(h(MoreLine, { text }, h('p', { 'data-history': true }, 'History row')));

  it('starts cut to one line, keeps every word and the history in the page, hidden [kills: text dropped, history removed]', () => {
    const el = render();
    const line = el.querySelector('[data-more-text]')!;
    expect(line.textContent).toBe(text);
    expect(line.className).toContain('truncate');
    expect(el.querySelector('button')!.textContent).toBe('More');
    expect(el.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
    const body = el.querySelector('[data-history]')!.parentElement!;
    expect(body.hasAttribute('hidden')).toBe(true);
  });

  it('More expands the text in place (no truncation) and shows the history; Less closes it again [kills: toggle does nothing, toggle one-way]', () => {
    const el = render();
    const btn = el.querySelector('button')!;
    act(() => btn.click());
    expect(el.querySelector('[data-more-text]')!.className).not.toContain('truncate');
    expect(el.querySelector('[data-history]')!.parentElement!.hasAttribute('hidden')).toBe(false);
    expect(btn.textContent).toBe('Less');
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    act(() => btn.click());
    expect(el.querySelector('[data-more-text]')!.className).toContain('truncate');
    expect(btn.textContent).toBe('More');
  });
});

describe('business rule groups are tabs routed by ?tab=', () => {
  const items = [
    { key: 'settlement', label: 'Settlement', count: 3 },
    { key: 'tax', label: 'Tax', count: 2 },
    { key: 'pos', label: 'POS', count: 5 },
  ];
  it('each tab is a link to ?tab=<key> with its row count; the current one is marked [kills: wrong param, count missing, no current mark]', () => {
    const html = renderToStaticMarkup(h(Tabs, { basePath: '/settings/business-rules', items, current: 'tax', label: 'Business rule groups' }));
    expect(html).toContain('href="/settings/business-rules?tab=settlement"');
    expect(html).toContain('href="/settings/business-rules?tab=tax"');
    expect(html).toMatch(/aria-current="page"[^>]*>(?:<span>Tax<\/span>)<span[^>]*>2<\/span>/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });

  const src = (p: string) => readFileSync(join(__dirname, '..', 'src', 'app', 'settings', p), 'utf8');
  it('the page reads sp.tab, falls back to the first group, and one group is drawn at a time [kills: ignores ?tab, default not first]', () => {
    const page = src('business-rules/page.tsx');
    expect(page).toContain('keys.find((k) => k === sp.tab) ?? keys[0]');
    expect(page).toContain('view.groups.find((g) => g.key === tab)');
    expect(page).not.toContain('view.groups.map((group) =>');
    expect(page).toContain('crumb={<><a href="/settings"');
  });
});

describe('the Add dialogs hold the existing add forms, same action', () => {
  const src = (p: string) => readFileSync(join(__dirname, '..', 'src', 'app', 'settings', p), 'utf8');
  it('sales channels: "Add channel" opens a dialog around the createSalesChannelAction form, with the store id and the same fields [kills: other action, storeId lost, fields dropped]', () => {
    const page = src('sales-channels/page.tsx');
    const modal = page.slice(page.indexOf('<FormModal trigger="Add channel"'), page.indexOf('</FormModal>'));
    expect(modal).toContain('action={createSalesChannelAction}');
    expect(modal).toContain('<input type="hidden" name="storeId" value={storeId} />');
    expect(modal).toContain('<ChannelFields');
    expect(modal).toContain('rules={SETTINGS_SALES_CHANNEL_RULES}');
    expect(page).toContain('action={updateSalesChannelAction}');
    expect(page).not.toContain('<StorePicker'); // T-711: the top bar is the only store switcher
  });
  it('expense categories: "Add category" dialog posts createCategoryAction; the row edits post the rename and account actions [kills: other action]', () => {
    const page = src('expense-categories/page.tsx');
    const modal = page.slice(page.indexOf('<FormModal trigger="+ Add category"'), page.indexOf('</FormModal>'));
    expect(modal).toContain('action={createCategoryAction}');
    expect(page).toContain('action={renameCategoryAction}');
    expect(page).toContain('action={setCategoryAccountAction}');
    expect(page).toContain('action={setCategoryActiveAction}');
    expect(page).toContain('<DataTable');
    expect(page).toContain('<Toolbar');
  });
});

describe('audit fixes (queue 79)', () => {
  const src = (p: string) => readFileSync(join(__dirname, '..', 'src', p), 'utf8');
  it('RowActions openMore starts the ⋯ sheet open so a refused editor inside it is visible; default stays closed [kills: openMore ignored, always open]', async () => {
    const { RowActions } = await import('../src/components/ui/RowActions');
    const more = { name: 'Rent', items: [{ key: 'a', node: h('p', { 'data-typed-editor': true }, 'editor') }] };
    expect(mount(h(RowActions, { more, openMore: true })).querySelector('[data-typed-editor]')).not.toBeNull();
    // closed: the editor still exists exactly once (server HTML, no-JS), but in the hidden holder - never in an open sheet
    const closed = mount(h(RowActions, { more }));
    expect(closed.querySelectorAll('[data-typed-editor]')).toHaveLength(1);
    expect(closed.querySelector('[data-row-sheet-closed] [data-typed-editor]')).not.toBeNull();
    expect(closed.querySelector('[data-row-sheet]')).toBeNull();
  });
  it('expense categories opens the sheet when the typed view sits in it [kills: openMore not passed, wrong form checked]', () => {
    const page = src('app/settings/expense-categories/page.tsx');
    expect(page).toContain('openMore={sheetHoldsTyped}');
    expect(page).toMatch(/sheetHoldsTyped = mapped\s*\? typedFor\(sp, EXPENSE_CATEGORY_ACCOUNT[^\n]*\n\s*: !c\.isSystem && typedFor\(sp, EXPENSE_CATEGORY_RENAME/);
  });
  it('a rule save and a refusal both return to the rule\'s own tab, and the flash accepts every group [kills: {} nav, tab regex missing a group]', () => {
    const actions = src('app/settings/business-rules/actions.ts');
    expect(actions).toContain("const nav = { tab: key.split('.')[0] ?? '' }");
    expect(actions.match(/redirectWithFlash\('\/settings\/business-rules', nav,/g)).toHaveLength(2);
    expect(actions).not.toContain("redirectWithFlash('/settings/business-rules', {}");
    const flash = src('lib/flash.ts');
    // Every group the page shows (RULE_GROUPS in lib.ts) must pass the flash's tab shape, or a save on that tab lands on the first tab.
    const tabLine = flash.split(/\r?\n/).find((l) => l.trim().startsWith('tab: /'))!.trim();
    const tabShape = new RegExp(tabLine.slice('tab: /'.length, tabLine.lastIndexOf('/')));
    const groups = [...src('app/settings/business-rules/lib.ts').matchAll(/namespace: '([a-z_]+)'/g)].map((m) => m[1]!);
    expect(groups).toEqual(expect.arrayContaining(['settlement', 'daily_review', 'customer']));
    for (const g of groups) expect(tabShape.test(g), g).toBe(true);
  });
  it('a rule with a scheduled change shows a "Changes on" badge beside its value and its tab counts "scheduled" [kills: badge dropped, attention dropped, wrong words]', () => {
    const page = src('app/settings/business-rules/page.tsx');
    expect(page).toContain('data-scheduled-badge');
    expect(page).toContain('`Changes on ${showDay(');
    expect(page).toContain('attention: g.items.filter((i) => i.scheduled.length > 0).length');
    expect(page).toContain('attentionWords="scheduled"');
    const html = renderToStaticMarkup(h(Tabs, { basePath: '/x', items: [{ key: 'tax', label: 'Tax', count: 2, attention: 1 }], current: 'tax', label: 'g', attentionWords: 'scheduled' }));
    expect(html).toContain('1 scheduled');
  });
  it('sales channels: banner says "Add the first with Add channel"; the two money sentences show on a phone too [kills: old wording, max-md:hidden back]', () => {
    const page = src('app/settings/sales-channels/page.tsx');
    expect(page).toContain('Add the first with Add channel');
    expect(page).not.toContain('Add the first below');
    expect(page.match(/data-money-sentence/g)).toHaveLength(2);
    expect(page).not.toMatch(/max-md:hidden">(Reaches the till on the day|\{platformish)/);
  });
});

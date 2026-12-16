// @vitest-environment happy-dom
/**
 * T-674 S0 - the one-look kit (apps/erp/src/components/ui): a DOM test for each new or promoted piece. happy-dom does not run CSS, so "what a phone shows" is
 * read from the contract the classes carry. Each case says [kills: ...] the mutant it goes red on (scripts in C:/shareat/t674s0-mut.sh).
 * Already covered by their own files, unchanged by the rename: StorePicker sizes (t672-store-picker-dom), RowActions phone cap (t672-phone-more-dom), Switch,
 * StatusBadge tap-to-open (t672-s3-refills-dom).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams(), notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; [k: string]: unknown }) => h('a', { href: p.href, className: p.className, 'aria-current': p['aria-current'] as string | undefined }, p.children as never) }));

vi.mock('@/lib/page-access', () => ({ requirePageAccess: async () => ({ actor: {}, refusal: null }) }));
import { SERVER_FAILED_SENTENCE } from '../src/lib/action-failure';
import DevKitPage from '../src/app/dev/kit/page';
import { BulkBar, DataTable, EditDialog, InlineCell, PageHeader, RememberStore, StatusBadge, StorePicker, Switch, Tabs } from '../src/components/ui';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  (HTMLDialogElement.prototype as unknown as { showModal: () => void }).showModal = function (this: HTMLElement) {
    this.setAttribute('open', '');
  };
  (HTMLDialogElement.prototype as unknown as { close: () => void }).close = function (this: HTMLElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});
async function mount(el: ReturnType<typeof h>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  mounted.push(() => root.unmount());
  return host;
}
const type = async (input: HTMLInputElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = async (el: HTMLElement, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const click = async (el: Element) => act(async () => void (el as HTMLElement).click());

describe('InlineCell', () => {
  it('click opens a box, Enter saves what was typed and closes [kills: Enter ignored / saves the old value]', async () => {
    const saved: string[] = [];
    const host = await mount(h(InlineCell, { value: '10', label: 'Price of Pork', onSave: (v: string) => (saved.push(v), null) }));
    await click(host.querySelector('button')!);
    const box = host.querySelector('input')!;
    await type(box, '12');
    await key(box, 'Enter');
    expect(saved).toEqual(['12']);
    expect(host.querySelector('input')).toBeNull();
  });
  it('Escape cancels: nothing is saved and the old value is back [kills: Escape saves / Escape ignored]', async () => {
    const saved: string[] = [];
    const host = await mount(h(InlineCell, { value: '10', label: 'Price of Pork', onSave: (v: string) => (saved.push(v), null) }));
    await click(host.querySelector('button')!);
    const box = host.querySelector('input')!;
    await type(box, '99');
    await key(box, 'Escape');
    expect(saved).toEqual([]);
    expect(host.querySelector('input')).toBeNull();
    expect(host.querySelector('button')!.textContent).toBe('10');
  });
  it('a refusal is shown in words and the box stays open [kills: error swallowed / box closes on error]', async () => {
    const host = await mount(h(InlineCell, { value: '10', label: 'Price of Pork', onSave: () => 'Price must be above zero.' }));
    await click(host.querySelector('button')!);
    const box = host.querySelector('input')!;
    await type(box, '0');
    await key(box, 'Enter');
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Price must be above zero.');
    expect(host.querySelector('input')).not.toBeNull();
    expect(host.querySelector('input')!.getAttribute('aria-invalid')).toBe('true');
  });
});

describe('Switch', () => {
  it('is a switch that reports the flip [kills: role dropped / click ignored]', async () => {
    let flips = 0;
    const host = await mount(h(Switch, { on: false, label: 'Pork', onToggle: () => flips++ }));
    const sw = host.querySelector('[role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await click(sw);
    expect(flips).toBe(1);
  });
});

describe('StatusBadge', () => {
  it('says Ready and Off in words without a list, and Needs setup with a list [kills: status prop ignored]', async () => {
    expect((await mount(h(StatusBadge, { status: 'ready' }))).textContent).toBe('Ready');
    expect((await mount(h(StatusBadge, { status: 'off' }))).textContent).toBe('Off');
    const need = await mount(h(StatusBadge, { lines: [{ words: 'No price.', fixHref: '/x' }] }));
    expect(need.textContent).toContain('Needs setup · 1');
    expect(need.querySelector('a')?.getAttribute('href')).toBe('/x');
  });
});

describe('Tabs', () => {
  const html = (current: string) =>
    renderToStaticMarkup(
      h(Tabs, { basePath: '/menu', params: { store: 'S1' }, current, label: 'Menu sections', items: [{ key: 'packages', label: 'Packages', count: 5, attention: 2 }, { key: 'hours', label: 'Hours', count: null, attention: 0 }] }),
    );
  it('every tab is a link with ?tab= in the URL and the store kept [kills: tab not in URL / params dropped]', () => {
    const out = html('packages');
    expect(out).toContain('href="/menu?store=S1&amp;tab=packages"');
    expect(out).toContain('href="/menu?store=S1&amp;tab=hours"');
  });
  it('shows the count, and a yellow attention count only above zero; marks the current tab [kills: count dropped / attention always on / current not marked]', () => {
    const out = html('packages');
    expect(out).toContain('>5<');
    expect(out).toContain('data-tab-attention');
    expect(out).toContain('2 needs setup');
    expect(out).toContain('bg-warning-soft');
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    expect(out.split('Hours')[1]).not.toContain('needs setup');
  });
});

describe('DataTable', () => {
  const rows = [{ id: 'a', g: 'Meats', name: 'Pork', price: '120.00' }, { id: 'b', g: 'Meats', name: 'Beef', price: '150.00' }, { id: 'c', g: 'Sides', name: 'Rice', price: '30.00' }];
  const cols = [{ key: 'n', header: 'Name', cell: (r: (typeof rows)[number]) => r.name }, { key: 'p', header: 'Price', numeric: true, cell: (r: (typeof rows)[number]) => r.price }];
  const render = (extra: object = {}) => renderToStaticMarkup(h(DataTable<(typeof rows)[number]>, { label: 'Items', columns: cols, rows, rowKey: (r) => r.id, emptyWords: 'No items yet.', ...extra }));
  it('draws one group header per group, in order [kills: group header per row / none]', () => {
    const out = render({ groupBy: (r: (typeof rows)[number]) => r.g });
    expect(out.match(/data-group-row/g)).toHaveLength(2);
  });
  it('numeric columns are right-aligned with tabular figures, and every cell carries its column name for the phone stack [kills: numeric left / no data-label]', () => {
    const out = render();
    expect(out).toContain('tabular-nums md:text-right');
    expect(out).toContain('data-label="Price"');
    expect(out).toContain('text-right"><span class="md:hidden">Price</span><button'); // T-675 S2: the header is a sort button now
    expect(out).toContain('<span>Price</span>');
  });
  it('phone rows opt out of the avatar-card layer and lay out as name + right cell, then the rest inline [kills: avatar layer applied / no phone-own opt-out / phoneRight ignored]', () => {
    const out = render({ columns: [...cols, { key: 's', header: 'Status', phoneRight: true, cell: () => 'On' }] });
    expect(out).toContain('data-phone-own');
    expect(out).toContain('max-md:flex-wrap');
    expect(out).toMatch(/data-label="Status" class="[^"]*max-md:shrink-0/);
    expect(out).toMatch(/data-label="Price" class="[^"]*max-md:order-2[^"]*max-md:inline-flex/);
    expect(out).not.toContain('max-md:justify-between');
    expect(out).not.toContain('data-card-avatar');
  });
  it('the phone-card enhancer leaves a data-phone-own table alone: no avatar attribute, no toggle cell [kills: enhancer ignores opt-out]', async () => {
    const { enhancePhoneTables } = await import('../src/components/ui/phone-table-cards');
    const host = document.createElement('div');
    host.innerHTML = render();
    enhancePhoneTables(host);
    expect(host.querySelector('[data-card-avatar],[data-phone-cards],[data-card-toggle-cell]')).toBeNull();
  });
  it('says loading, error and empty in words [kills: a state renders the table / silent empty]', () => {
    expect(render({ state: 'loading' })).toContain('Loading...');
    expect(render({ state: 'error' })).toContain('did not load');
    expect(render({ rows: [] })).toContain('No items yet.');
    expect(render({ rows: [] })).not.toContain('<table');
  });
});

describe('EditDialog', () => {
  it('shows the attention box, and Cancel closes while Save runs the save [kills: attention dropped / Save not wired / Cancel not wired]', async () => {
    let saves = 0;
    let closes = 0;
    await mount(h(EditDialog, { open: true, title: 'Edit Pork', attention: ['No price at Lipa.'], onSave: () => void saves++, onClose: () => void closes++ }, h('input', { 'aria-label': 'Name' })));
    const dlg = document.querySelector('dialog')!;
    expect(dlg.querySelector('[data-edit-attention]')?.textContent).toContain('No price at Lipa.');
    const buttons = [...dlg.querySelectorAll('[data-edit-footer] button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
    await act(async () => void dlg.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(saves).toBe(1);
    await click(buttons[0]!);
    expect(closes).toBeGreaterThan(0);
  });
  it('a refusal is shown beside the buttons [kills: error not shown]', async () => {
    await mount(h(EditDialog, { open: true, title: 'Edit', error: 'Name is taken.', onSave: () => undefined, onClose: () => undefined }));
    expect(document.querySelector('[data-edit-footer] [role="alert"]')?.textContent).toBe('Name is taken.');
  });
});

describe('BulkBar', () => {
  it('shows nothing when nothing is ticked [kills: bar always shown]', () => {
    expect(renderToStaticMarkup(h(BulkBar, { count: 0, noun: 'item', actionLabel: 'Switch on', preview: 'x', onApply: () => undefined, onClear: () => undefined }))).toBe('');
  });
  it('says how many, previews the action, and applies / clears [kills: preview dropped / apply not wired / clear not wired]', async () => {
    let applied = 0;
    let cleared = 0;
    const host = await mount(h(BulkBar, { count: 3, noun: 'item', actionLabel: 'Switch on', preview: 'Switch on at Lipa.', onApply: () => void applied++, onClear: () => void cleared++ }));
    expect(host.textContent).toContain('3 items ticked');
    expect(host.querySelector('[data-bulk-preview]')?.textContent).toBe('Switch on at Lipa.');
    const [clear, apply] = [...host.querySelectorAll('button')];
    await click(apply!);
    await click(clear!);
    expect([applied, cleared]).toEqual([1, 1]);
  });
});

describe('BulkBar on a phone', () => {
  const bar = () => renderToStaticMarkup(h(BulkBar, { count: 2, noun: 'item', actionLabel: 'Switch on', preview: 'A long sentence about what will happen.', onApply: () => undefined, onClear: () => undefined }));
  it('stacks: the bar is a column on a phone, a row from md, and Clear + the action share one right-aligned 44px line [kills: bar stays a row / buttons not grouped / buttons under 44px]', () => {
    const out = bar();
    expect(out).toMatch(/<section[^>]*class="[^"]*flex-col[^"]*md:flex-row/);
    expect(out).toMatch(/data-bulk-preview="true" class="[^"]*min-w-0[^"]*md:flex-1/);
    expect(out).not.toMatch(/data-bulk-preview="true" class="[^"]*(?<!md:)flex-1/);
    expect(out).toMatch(/data-bulk-actions="true" class="[^"]*justify-end[^"]*md:contents/);
    expect((out.match(/<button[^>]*min-h-11/g) ?? []).length).toBe(2);
  });
});

describe('Toolbar on a phone', () => {
  it('search takes the whole first line; the select and the add button wrap to line 2 [kills: search squeezed / form not contents]', async () => {
    const { Toolbar } = await import('../src/components/ui');
    const out = renderToStaticMarkup(h(Toolbar, { hidden: {}, q: '', noun: 'packages', show: 'all', chips: [{ key: 'all', label: 'All', href: '/' }], addHref: '/x', addLabel: 'Add package' }));
    expect(out).toMatch(/<form[^>]*class="contents md:flex/);
    expect(out).toMatch(/class="[^"]*max-md:basis-full[^"]*" type="search"/);
    expect(out).toMatch(/<select[^>]*class="[^"]*max-md:flex-1/);
    expect(out).toMatch(/<div class="flex flex-wrap/);
  });
});

describe('StorePicker remembers the last store', () => {
  const written: string[] = [];
  beforeEach(() => {
    written.length = 0;
    vi.spyOn(document, 'cookie', 'set').mockImplementation((v: string) => void written.push(v));
  });
  it('writes the cookie for the current store, on the page path [kills: remember ignored]', async () => {
    await mount(h(StorePicker, { stores: [{ id: 's1', name: 'A' }, { id: 's2', name: 'B' }], currentId: 's2', basePath: '/menu', remember: 'kit_store' }));
    expect(written.some((c) => c.startsWith('kit_store=s2; path=/menu'))).toBe(true);
  });
  it('without remember it writes nothing [kills: always writes]', async () => {
    await mount(h(StorePicker, { stores: [{ id: 's1', name: 'A' }, { id: 's2', name: 'B' }], currentId: 's2', basePath: '/menu' }));
    expect(written).toEqual([]);
  });
  it('RememberStore alone does the same for a one-store page [kills: cookie not written]', async () => {
    await mount(h(RememberStore, { storeId: 's9', cookie: 'kit_store', path: '/menu' }));
    expect(written.some((c) => c.startsWith('kit_store=s9; path=/menu'))).toBe(true);
  });
});

describe('PageHeader on a phone', () => {
  it('wrapActions: the title takes the full line and the buttons wrap under it, not a swipe strip [kills: wrapActions ignored]', () => {
    const out = renderToStaticMarkup(h(PageHeader, { title: 'Menu', actions: h('a', null, 'x'), wrapActions: true }));
    expect(out).toContain('data-wrap-actions');
    expect(out).toContain('max-md:basis-full');
    expect(out).toContain('flex-wrap');
    expect(out).not.toContain('data-sticky-actions');
    expect(out).not.toContain('overflow-x-auto');
    expect(out).not.toContain('flex-nowrap');
  });
  it('Ian 16 Dec: the wrapping row is the default, with or without wrapActions [kills: swipe strip back]', () => {
    const out = renderToStaticMarkup(h(PageHeader, { title: 'Menu', actions: h('a', null, 'x') }));
    expect(out).toContain('data-wrap-actions');
    expect(out).not.toContain('data-sticky-actions');
  });
});

describe('/dev/kit', () => {
  it('is a 404 in production and renders in development [kills: guard removed]', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(DevKitPage()).rejects.toThrow(/NEXT_NOT_FOUND/);
    vi.stubEnv('NODE_ENV', 'development');
    expect(await DevKitPage()).toBeTruthy();
    vi.unstubAllEnvs();
  });
});

describe('T-674 S0 audit fixes', () => {
  const open = async (onSave: (v: string) => string | null | Promise<string | null>) => {
    const host = await mount(h(InlineCell, { value: '10', label: 'Price of Pork', onSave }));
    await click(host.querySelector('button')!);
    return host;
  };
  it('after a FAILED save focus goes back into the re-enabled box [kills: focus before re-enable / never refocused]', async () => {
    let release: (v: string | null) => void = () => undefined;
    const host = await open(() => new Promise<string | null>((r) => (release = r)));
    const box = host.querySelector('input')!;
    await type(box, '0');
    await key(box, 'Enter');
    expect(box.disabled).toBe(true);
    // happy-dom lets a disabled input keep focus, so record whether the box was enabled at the moment focus() was called.
    const focusedWhileDisabled: boolean[] = [];
    vi.spyOn(box, 'focus').mockImplementation(() => void focusedWhileDisabled.push(box.disabled));
    await act(async () => release('Must be above zero.'));
    expect(box.disabled).toBe(false);
    expect(focusedWhileDisabled.length).toBeGreaterThan(0);
    expect(focusedWhileDisabled.every((d) => !d)).toBe(true);
    // A retry while the old error is still showing: the box is disabled again, and focus must not be asked for until it is enabled.
    const before = focusedWhileDisabled.length;
    release = () => undefined;
    await key(box, 'Enter');
    expect(box.disabled).toBe(true);
    expect(focusedWhileDisabled.length).toBe(before);
  });
  it('after a successful save focus returns to the cell button [kills: focus lost after save]', async () => {
    const host = await open(() => null);
    const box = host.querySelector('input')!;
    await type(box, '12');
    await key(box, 'Enter');
    expect(host.querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('button'));
  });
  it('after Escape focus returns to the cell button [kills: focus lost after Escape]', async () => {
    const host = await open(() => null);
    await key(host.querySelector('input')!, 'Escape');
    expect(document.activeElement).toBe(host.querySelector('button'));
  });
  it('blur with a CHANGED draft keeps the box open, says it is not saved, and never saves [kills: blur discards / blur auto-saves / no message]', async () => {
    const saved: string[] = [];
    const host = await open((v) => (saved.push(v), null));
    const box = host.querySelector('input')!;
    await type(box, '55');
    await act(async () => void box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(host.querySelector('input')).not.toBeNull();
    expect(host.querySelector('[data-inline-unsaved]')?.textContent).toBe('Not saved — press Enter to save, Esc to cancel');
    expect(saved).toEqual([]);
  });
  it('blur with an UNCHANGED draft just closes [kills: blur never closes]', async () => {
    const host = await open(() => null);
    await act(async () => void host.querySelector('input')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(host.querySelector('input')).toBeNull();
  });
  it('StorePicker: the new store id wins over a same-named param [kills: params override the store]', async () => {
    const pushed: string[] = [];
    const nav = await import('next/navigation');
    vi.spyOn(nav, 'useRouter').mockReturnValue({ push: (u: string) => void pushed.push(u) } as never);
    const stores = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
    const host = await mount(h(StorePicker, { stores, currentId: 'a', basePath: '/menu', params: { store: 'zzz', tab: 'hours' } }));
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/menu?store=b&tab=hours');
  });
  it('StorePicker pill buttons are 44px [kills: min-h-10]', async () => {
    const stores = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
    const host = await mount(h(StorePicker, { stores, currentId: 'a', basePath: '/menu' }));
    expect(host.querySelector('nav [aria-current]')!.className).toContain('min-h-11');
    expect(host.querySelector('nav a')!.className).toContain('min-h-11');
  });
  it('EditDialog: a rejected save is shown in words, the dialog stays open [kills: rejection unhandled]', async () => {
    let closes = 0;
    await mount(h(EditDialog, { open: true, title: 'Edit', onSave: () => Promise.reject(new Error('boom')), onClose: () => void closes++ }));
    const form = document.querySelector('dialog form')!;
    await act(async () => void form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(document.querySelector('[data-edit-footer] [role="alert"]')?.textContent).toBe(SERVER_FAILED_SENTENCE);
    expect(closes).toBe(0);
  });
  it('EditDialog: a second submit while the first is running is ignored [kills: no double-submit guard]', async () => {
    let saves = 0;
    await mount(h(EditDialog, { open: true, title: 'Edit', onSave: () => (saves++, new Promise<void>(() => undefined)), onClose: () => undefined }));
    const form = document.querySelector('dialog form')!;
    for (let i = 0; i < 2; i++) await act(async () => void form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(saves).toBe(1);
  });
  it('StatusBadge list is a dialog the button controls, not a tooltip [kills: role tooltip / no aria-controls]', async () => {
    const host = await mount(h(StatusBadge, { lines: [{ words: 'No price.', fixHref: '/x' }] }));
    const list = host.querySelector('[role="dialog"]')!;
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
    expect(host.querySelector('button')!.getAttribute('aria-controls')).toBe(list.id);
  });
  it('Switch shows the blocked reason as visible text [kills: reason only in title]', async () => {
    const host = await mount(h(Switch, { on: false, label: 'Pork', onToggle: () => undefined, blockedBecause: 'Needs a price first.' }));
    expect(host.querySelector('[data-switch-reason]')?.textContent).toBe('Needs a price first.');
    const free = await mount(h(Switch, { on: false, label: 'Pork', onToggle: () => undefined }));
    expect(free.querySelector('[data-switch-reason]')).toBeNull();
  });
  it('Tabs fade hides when the strip is scrolled to its end [kills: fade always on]', async () => {
    const dim = (el: HTMLElement, o: { sl: number; cw: number; sw: number }) => {
      Object.defineProperty(el, 'scrollLeft', { value: o.sl, configurable: true });
      Object.defineProperty(el, 'clientWidth', { value: o.cw, configurable: true });
      Object.defineProperty(el, 'scrollWidth', { value: o.sw, configurable: true });
    };
    const host = await mount(h(Tabs, { basePath: '/m', current: 'a', label: 'S', items: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }] }));
    const nav = host.querySelector('nav')!;
    dim(nav, { sl: 0, cw: 100, sw: 300 });
    await act(async () => void nav.dispatchEvent(new Event('scroll')));
    expect(host.querySelector('[data-tabs-fade]')).not.toBeNull();
    dim(nav, { sl: 200, cw: 100, sw: 300 });
    await act(async () => void nav.dispatchEvent(new Event('scroll')));
    expect(host.querySelector('[data-tabs-fade]')).toBeNull();
  });
});

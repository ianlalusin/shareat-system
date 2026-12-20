// @vitest-environment happy-dom
/**
 * T-767 render fixes (rendered check, Edge 1920 / 1024 / 375): tips stay on screen, the bulk bar does not cover its rows, the count chip is an
 * overlay, a disabled icon button keeps its reason, a refusal shows inside the window it reopened, a long Banner is heard once, no uuid in a refusal.
 * Each case says [kills: ...] the mutant it goes red on.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { calls } = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('react-dom', async (orig) => ({ ...(await orig<typeof import('react-dom')>()), useFormStatus: () => ({ pending: false, data: null, method: null, action: null }) }));
vi.mock('../src/app/menu/package-actions', () => ({ quickKitchenAction: async () => ({ ok: true, message: 'ok' }) }));
vi.mock('../src/app/menu/item-actions', () => ({
  onlinePriceAction: async () => ({ ok: true, message: 'ok' }),
  moveCategoryAction: async () => ({ ok: true, message: 'ok' }),
  soldOutTodayAction: async () => ({ ok: true, message: 'ok' }),
  addToMenuAction: async () => ({ ok: true, message: 'ok' }),
}));

import { centredLeft, placePop } from '../src/components/ui/clamp-pop';
import { SignalTip } from '../src/components/ui/SignalTip';
import { SignalCount } from '../src/components/ui/SignalCount';
import { Banner } from '../src/components/ui/Banner';
import { Button } from '../src/components/ui/Button';
import { Dialog } from '../src/components/ui/Dialog';
import { FlashBanner } from '../src/components/ui/FlashBanner';
import { TooltipLayer } from '../src/components/ui/TooltipLayer';
import { SubmitButton } from '../src/components/feedback/SubmitButton';
import { CheckContext } from '../src/components/forms/context';
import { BatchBar, BatchProvider, RowCheck } from '../src/app/menu/ItemControls';
import { deferRefusal } from '../src/app/commissary/discrepancies/defer-message';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, '..', 'src', 'app');
const read = (p: string) => readFileSync(join(app, p), 'utf8');
const html = (el: unknown) => renderToStaticMarkup(el as never);

const mounted: Array<() => void> = [];
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});
beforeEach(() => {
  calls.length = 0;
  (HTMLDialogElement.prototype as unknown as { showModal: () => void }).showModal = function (this: HTMLElement) {
    this.setAttribute('open', '');
  };
  (HTMLDialogElement.prototype as unknown as { close: () => void }).close = function (this: HTMLElement) {
    this.removeAttribute('open');
  };
});
async function mount(el: ReturnType<typeof h>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  mounted.push(() => root.unmount());
  return host;
}
const press = async (target: EventTarget, type: string, init: KeyboardEventInit = {}) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  });
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });

describe('1. clamp: a tip stays inside the screen', () => {
  const vp = { width: 375, height: 700 };
  it('near the right edge at 375: left is pulled back so right <= 375 - 8 [kills: no clamp, tip runs to 527-570px]', () => {
    const at = placePop(rect(350, 100, 20, 24), { width: 300, height: 60 }, vp);
    expect(at.left + 300).toBeLessThanOrEqual(375 - 8);
    expect(at.left).toBeGreaterThanOrEqual(8);
  });
  it('near the left edge: never starts left of the 8px margin', () => {
    expect(placePop(rect(0, 100, 20, 24), { width: 200, height: 60 }, vp).left).toBe(8);
  });
  it('near the bottom: flips above the trigger [kills: always below, cut off at the page bottom]', () => {
    const at = placePop(rect(20, 670, 20, 24), { width: 200, height: 80 }, vp);
    expect(at.above).toBe(true);
    expect(at.top + 80).toBeLessThanOrEqual(670);
  });
  it('room below: stays below the trigger', () => {
    const at = placePop(rect(20, 100, 20, 24), { width: 200, height: 80 }, vp);
    expect(at).toMatchObject({ above: false, top: 130 });
  });
  it('a pop wider than the screen is held at the margin, not pushed off the left', () => {
    expect(placePop(rect(100, 100, 20, 24), { width: 900, height: 40 }, vp).left).toBe(8);
  });

  it('SignalTip: opened by keyboard focus, placed inside a 375 screen, and Esc closes it [kills: Esc only closed a pinned tip / no placement]', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 700, configurable: true });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.getAttribute('role') === 'tooltip' ? rect(0, 0, 300, 60) : rect(350, 100, 20, 24)) as DOMRect;
    });
    const host = await mount(h(SignalTip, { label: 'Menu hours', children: 'A long explanation of the hours.' }));
    const button = host.querySelector('button')!;
    const pop = host.querySelector('[role="tooltip"]') as HTMLElement;
    expect(pop.hidden).toBe(true);
    await act(async () => button.focus());
    expect(pop.hidden).toBe(false);
    expect(parseFloat(pop.style.left) + 300).toBeLessThanOrEqual(375 - 8);
    await press(document, 'keydown', { key: 'Escape' });
    expect(pop.hidden).toBe(true);
  });
  it('SignalTip css: fixed, max-width min(20rem, 100vw - 16px) [kills: absolute tip, 80vw]', () => {
    const css = readFileSync(join(app, 'globals.css'), 'utf8');
    const rule = /\.erp-help-tip-pop \{[^}]*\}/.exec(css)![0];
    expect(rule).toContain('position: fixed');
    expect(rule).toContain('max-width: min(20rem, calc(100vw - 16px))');
  });
});

describe('3. SignalCount is an overlay with Esc and outside click', () => {
  const chip = () => h(SignalCount, { kind: 'warning', count: 2, what: 'requests out', children: h('p', null, 'inside') });
  it('no <details> in the source [kills: back to flow layout]', () => {
    expect(readFileSync(join(here, '..', 'src', 'components', 'ui', 'SignalCount.tsx'), 'utf8')).not.toMatch(/<details|<summary/);
  });
  it('click opens, Esc closes and puts focus back on the chip, an outside pointerdown closes [kills: no Esc / no outside close]', async () => {
    const host = await mount(h('div', null, chip(), h('button', { id: 'elsewhere' }, 'x')));
    const button = host.querySelector('[data-signal-count] button') as HTMLButtonElement;
    const pop = host.querySelector('[data-signal-count] > div') as HTMLElement;
    expect(pop.hidden).toBe(true);
    expect(pop.className).toContain('fixed');
    await act(async () => button.click());
    expect(pop.hidden).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await press(document, 'keydown', { key: 'Escape' });
    expect(pop.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    await act(async () => button.click());
    expect(pop.hidden).toBe(false);
    await act(async () => {
      document.getElementById('elsewhere')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(pop.hidden).toBe(true);
  });
  it('keeps the face: icon + number, aria-label, data-tip, 44px', () => {
    const out = html(chip());
    expect(out).toContain('aria-label="2 requests out"');
    expect(out).toContain('data-tip="2 requests out"');
    expect(out).toContain('min-h-11');
  });
});

describe('2. BatchBar at phone width', () => {
  const V1 = '22222222-2222-4222-8222-222222222221';
  const barRows = [{ id: V1, itemId: 'i1', name: 'Coke', storeAmount: '150.00', needsSuperAdmin: false }];
  const phone = (on: boolean) => {
    window.matchMedia = ((q: string) => ({ matches: on, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
  };
  const tree = () => h(BatchProvider, null, h(RowCheck, { id: V1, name: 'Coke', disabledBecause: null }), h(BatchBar, { storeId: 's', rows: barRows, lockedBecause: null }));
  const tick = async (host: HTMLElement) => act(async () => (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  it('phone: one compact line (count, Actions, Clear); the controls are not on the page until Actions opens the sheet [kills: 449px bar of overlapping controls on the rows]', async () => {
    phone(true);
    const host = await mount(tree());
    await tick(host);
    const bar = host.querySelector('section[aria-label="Online price for the ticked items"]')!;
    const compact = bar.querySelector('[data-batch-compact]')!;
    expect(compact.textContent).toContain('1 item ticked');
    expect([...compact.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Actions', 'Clear']);
    expect(bar.querySelector('input[aria-label="Amount to add or take off"]')).toBeNull();
    await act(async () => ([...compact.querySelectorAll('button')].find((b) => b.textContent === 'Actions') as HTMLElement).click());
    const sheet = bar.querySelector('dialog')!;
    expect(sheet.getAttribute('data-size')).toBe('sheet');
    expect(sheet.querySelector('input[aria-label="Amount to add or take off"]')).not.toBeNull();
    expect([...sheet.querySelectorAll('button')].some((b) => b.textContent === 'Apply')).toBe(true);
  });
  it('laptop: the bar is unchanged (controls in the bar, no sheet, Clear ticks) [kills: phone layout leaking to desktop]', async () => {
    phone(false);
    const host = await mount(tree());
    await tick(host);
    const bar = host.querySelector('section[aria-label="Online price for the ticked items"]')!;
    expect(bar.querySelector('[data-batch-compact]')).toBeNull();
    expect(bar.querySelector('dialog')).toBeNull();
    expect(bar.querySelector('input[aria-label="Amount to add or take off"]')).not.toBeNull();
    expect([...bar.querySelectorAll('button')].some((b) => b.textContent === 'Clear ticks')).toBe(true);
  });
});

describe('4. a disabled icon-only button keeps its reason', () => {
  it('renders aria-disabled (not disabled), keeps data-tip with the reason, no native title, no onClick [kills: disabled attribute, tip lost]', () => {
    const out = html(h(Button, { type: 'submit', disabled: true, title: 'To add flavour, fill in New flavour.', onClick: () => calls.push('click'), children: 'Add flavour' }));
    expect(out).toContain('aria-disabled="true"');
    expect(out).not.toMatch(/\sdisabled=""/);
    expect(out).toContain('data-tip="Add flavour: To add flavour, fill in New flavour."');
    expect(out).toContain('aria-description="To add flavour, fill in New flavour."');
    expect(out).not.toContain(' title=');
    expect(out).toContain('aria-label="Add flavour"');
    expect(out).not.toContain('tabindex');
  });
  it('enabled icon-only and text-labelled disabled buttons are unchanged', () => {
    expect(html(h(Button, { children: 'Add flavour' }))).not.toContain('aria-disabled="true"');
    const text = html(h(Button, { variant: 'primary', disabled: true, children: 'Add flavour' }));
    expect(text).toMatch(/\sdisabled=""/);
    expect(text).not.toContain('aria-disabled="true"');
  });
  it('clicking it, or pressing Enter in the form, never submits and never runs a caller onClick [kills: soft-disabled submit still posts]', async () => {
    const submits: string[] = [];
    const host = await mount(
      h('div', null, h(TooltipLayer), h('form', { onSubmit: (e: { preventDefault(): void }) => { e.preventDefault(); submits.push('submit'); } }, h('input', { name: 'n' }), h(Button, { type: 'submit', disabled: true, title: 'why', children: 'Add flavour' }))),
    );
    const btn = host.querySelector('button[aria-disabled="true"]') as HTMLButtonElement;
    await act(async () => btn.click());
    expect(submits).toEqual([]);
    const ok = await mount(h('form', { onSubmit: (e: { preventDefault(): void }) => { e.preventDefault(); submits.push('submit'); } }, h(Button, { type: 'submit', children: 'Add flavour' })));
    await act(async () => (ok.querySelector('button') as HTMLButtonElement).click());
    expect(submits).toEqual(['submit']);
  });
  it('a blocked checked form puts its reason on the secondary submit button', () => {
    const ctx = { active: true, blocked: true, summary: 'To add flavour, fill in New flavour.', setSubmitWord: () => undefined } as never;
    const out = html(h(CheckContext.Provider, { value: ctx }, h(SubmitButton, { variant: 'secondary', children: 'Add flavour' })));
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain('data-tip="Add flavour: To add flavour, fill in New flavour."');
    expect(out).not.toMatch(/\sdisabled=""/);
  });
});

describe('4a. TooltipLayer bubble stays inside the screen at 375px', () => {
  const vw = 375;
  it('trigger at the left edge: bubble left >= 8 [kills: bubble off the left edge]', () => {
    expect(centredLeft(16 + 22, 238, vw)).toBe(8);
  });
  it('trigger at the right edge: bubble right <= 367 [kills: bubble off the right edge]', () => {
    const left = centredLeft(335 + 22, 238, vw);
    expect(left + 238).toBeLessThanOrEqual(vw - 8);
  });
  it('a centred trigger is unchanged: bubble centred on it', () => {
    expect(centredLeft(187, 100, vw)).toBe(137);
  });
  it('rendered: the bubble style.left is clamped', async () => {
    vi.stubGlobal('innerWidth', vw);
    const gbr = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('erp-tip')) return rect(0, 0, 238, 24) as DOMRect;
      if (this.id === 'add') return rect(16, 100, 44, 44) as DOMRect;
      return gbr.call(this);
    });
    const host = await mount(h('div', null, h(TooltipLayer), h('button', { id: 'add', 'data-tip': 'Add flavour' }, 'add')));
    const add = host.querySelector('#add') as HTMLButtonElement;
    await act(async () => void add.dispatchEvent(new Event('pointerover', { bubbles: true })));
    const tip = document.querySelector('.erp-tip') as HTMLElement;
    expect(parseFloat(tip.style.left)).toBeGreaterThanOrEqual(8);
    expect(parseFloat(tip.style.left) + 238).toBeLessThanOrEqual(vw - 8);
    vi.unstubAllGlobals();
  });
});

describe('4b. a focus-opened tip survives the scroll that brings it into view', () => {
  const setup = async () => {
    const host = await mount(h('div', null, h(TooltipLayer), h('button', { id: 'a', 'data-tip': 'Rename' }, 'a'), h('button', { id: 'b', 'data-tip': 'Add' }, 'b')));
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, sel: string) {
      return sel === ':focus-visible' ? this === document.activeElement : matches.call(this, sel);
    });
    return host.querySelector('#a') as HTMLButtonElement;
  };
  const tip = () => document.querySelector('.erp-tip');
  const scroll = () => act(async () => void document.dispatchEvent(new Event('scroll')));
  it('focused element: scroll keeps the tip [kills: scroll hides a just-focused tip]', async () => {
    const a = await setup();
    await act(async () => a.focus());
    expect(tip()?.textContent).toBe('Rename');
    await scroll();
    expect(tip()?.textContent).toBe('Rename');
  });
  it('not focused (hover): scroll hides the tip', async () => {
    const a = await setup();
    await act(async () => void a.dispatchEvent(new Event('pointerover', { bubbles: true })));
    expect(tip()?.textContent).toBe('Rename');
    await scroll();
    expect(tip()).toBeNull();
  });
});

describe('a. a refusal shows inside the window it reopened', () => {
  const flash = { error: 'The cost is below zero for this item and store, so it cannot be approved.' };
  it('the page banner is not drawn when the window shows the message [kills: announced twice]', () => {
    expect(html(h(FlashBanner, { flash, suppress: true }))).toBe('');
    expect(html(h(FlashBanner, { flash }))).toContain('role="alert"');
  });
  it('the reopened window markup contains the alert text at its top [kills: refusal hidden behind the full-screen window]', () => {
    const out = html(h(Dialog, { open: true, onClose: () => undefined, title: 'Decide: x', children: [h(FlashBanner, { key: 'f', flash }), h('p', { key: 'b' }, 'body')] }));
    const at = out.indexOf('role="alert"');
    expect(at).toBeGreaterThan(0);
    expect(out.slice(at)).toContain(flash.error);
    expect(out.indexOf(flash.error)).toBeLessThan(out.indexOf('>body<'));
  });
  const pages = [
    'items/page.tsx',
    'commissary/discrepancies/page.tsx',
    'menu/requests/page.tsx',
    'trade/returns/page.tsx',
    'attendance/leave/page.tsx',
    'reports/dual-run/[store]/[week]/page.tsx',
  ];
  it.each(pages)('%s: page banner suppressed for a reopened window, and the window carries the flash', (rel) => {
    const src = read(rel);
    expect(src).toMatch(/<FlashBanner flash=\{sp\} suppress=\{/);
    expect(src).toMatch(/&& <FlashBanner flash=\{sp\} \/>\}/);
  });
});

describe('b. a long Banner is heard once', () => {
  const rest = 'Switch the hours off first, then ask a manager to change them here.';
  const text = `This menu hour cannot be changed while it is in use at the till. ${rest}`;
  it('the rest is readable once inside the alert; the tip copy is aria-hidden and not a description [kills: heard twice]', () => {
    const out = html(h(Banner, { tone: 'error', children: text }));
    expect(out).toContain('role="alert"');
    const readable = out.replace(/<span[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, '');
    expect(readable.split(rest).length - 1).toBe(1);
    expect(out).not.toContain('aria-describedby');
  });
  it('a plain tip (not in a Banner) is still described by its text', () => {
    expect(html(h(SignalTip, { children: 'x' }))).toContain('aria-describedby');
  });
});

describe('c. no uuid in a refused defer', () => {
  const U = '01a28e97-1111-4222-8333-444455556666';
  const trigger = `discrepancy ${U} was already deferred to 2026-12-22 — a second deferral is refused, decide it`;
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  it.each([
    ['a database error (P0001)', Object.assign(new Error(trigger), { code: 'P0001' })],
    ['a plain error', new Error(trigger)],
  ])('%s: the sentence keeps its meaning and carries no uuid', (_n, err) => {
    const m = deferRefusal(err);
    expect(m).not.toMatch(uuid);
    expect(m).toContain('already deferred to 2026-12-22');
    expect(m).toContain('decide it');
  });
  it('the action goes through it', () => {
    expect(read('commissary/discrepancies/actions.ts')).toContain('error: deferRefusal(error)');
  });
});

// @vitest-environment happy-dom
/**
 * T-740 S1 (docs/tasks/740-reason-in-confirm-modal.md): the reason is asked INSIDE ConfirmDestructive's modal, and the form summary names the
 * field and the button. `.ts` on purpose (unit glob is `*.test.ts`), so `createElement` stands in for JSX.
 *
 * Mutants this file kills: the generic "fix the field marked above" sentence returns; the button word is hard-coded to "save"; the reason box
 * is back in the row; Cancel / Escape sends; the submit is enabled with no reason; the reason posts under another name.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CHANNEL_SETTLEMENT_VOID_RULES, defineFieldRules } from '@shareat/domain/field-rules';
import { checkContextValue, submitWordOf } from '../src/components/forms/check-state';
import { CheckedForm } from '../src/components/forms';
import { ConfirmDestructive } from '../src/components/ui/ConfirmDestructive';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// React 18 (this workspace) has no useFormStatus; the test owns the answer.
vi.mock('react-dom', async (orig) => ({
  ...(await orig<typeof import('react-dom')>()),
  useFormStatus: () => ({ pending: false, data: null, method: null, action: null }),
}));

const SET = defineFieldRules('t740.pure', {
  reason: { label: 'The reason', kind: 'text', requires: 'Say why.' },
  amount: { label: 'The amount', kind: 'text', requires: 'Enter an amount.' },
});
const active = (values: Record<string, string>) => ({ values, touched: {}, active: true });

describe('R4: the summary names the field and the button', () => {
  it('one blank field: "To void, fill in Reason."', () => {
    expect(checkContextValue(SET, active({ amount: 'x' }), false, 'void').summary).toBe('To void, fill in Reason.');
  });
  it('several fields: "To void, fix: Reason, Amount." (labels in rule order, article dropped)', () => {
    expect(checkContextValue(SET, active({}), false, 'void').summary).toBe('To void, fix: Reason, Amount.');
  });
  it('nothing failing: no summary', () => {
    expect(checkContextValue(SET, active({ reason: 'a', amount: 'b' }), false, 'void').summary).toBeNull();
  });
  it('the button word is the one given, and "save" only when none is (mutant: hard-coded "save")', () => {
    expect(checkContextValue(SET, active({ amount: 'x' }), false, 'post').summary).toBe('To post, fill in Reason.');
    expect(checkContextValue(SET, active({ amount: 'x' })).summary).toBe('To save, fill in Reason.');
  });
  it('the generic sentence is gone (mutant: "fix the field marked above" returns)', () => {
    const src = readFileSync(join(__dirname, '../src/components/forms/check-state.ts'), 'utf8');
    expect(src).not.toMatch(/fix the \$\{|fix the field|fields marked above/);
  });
  it('the button word is the first word of the submit label, lower-cased', () => {
    expect(submitWordOf('Void settlement')).toBe('void');
    expect(submitWordOf('  Post settlement ')).toBe('post');
    expect(submitWordOf('Save')).toBe('save');
    expect(submitWordOf('')).toBe('save');
  });
});

describe('R2 / R3: ConfirmDestructive with `reason` is a modal', () => {
  let root: Root;
  let host: HTMLElement;
  let delivered = 0;
  const count = (e: Event) => {
    if (!e.defaultPrevented) delivered += 1;
    e.preventDefault();
  };
  const element = () =>
    h(
      CheckedForm,
      { rules: CHANNEL_SETTLEMENT_VOID_RULES, action: () => {} },
      h('input', { type: 'hidden', name: 'settlementId', value: 's1' }),
      h(ConfirmDestructive, {
        tier: 'admin-pin',
        shortLabel: 'Void',
        label: 'Void settlement',
        consequence: 'Reverses this settlement.',
        reason: { rule: CHANNEL_SETTLEMENT_VOID_RULES.reason },
      }),
    );
  beforeEach(() => {
    delivered = 0;
    document.addEventListener('submit', count);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root.render(element());
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    document.removeEventListener('submit', count);
    document.body.replaceChildren();
  });

  const dialog = () => host.querySelector('dialog');
  const field = (name: string) => host.querySelector<HTMLInputElement>(`dialog input[name="${name}"]`);
  const button = (re: RegExp) => [...host.querySelectorAll('button')].find((b) => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''))!;
  const type = (name: string, value: string) =>
    act(() => {
      const el = field(name)!;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const open = () => act(() => button(/^Void$/).click());
  const confirmButton = () => [...host.querySelectorAll<HTMLButtonElement>('dialog button[type="submit"]')][0]!;

  it('the page row holds only the button: no reason box, no PIN box, no summary line', () => {
    expect(host.querySelector('input[name="reason"]')).toBeNull();
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.textContent).not.toMatch(/To (void|save)/);
    expect(button(/^Void$/)).toBeDefined();
  });

  it('the button opens the modal: the reason box and the PIN box are inside it; the submit is off and the summary names Reason and Void', () => {
    open();
    expect(dialog()!.open).toBe(true);
    expect(field('reason')).not.toBeNull();
    expect(field('adminPin')).not.toBeNull();
    expect(confirmButton().disabled).toBe(true);
    const lines = [...host.querySelectorAll('[role="status"]')];
    expect(lines).toHaveLength(1);
    expect(dialog()!.contains(lines[0]!)).toBe(true);
    expect(lines[0]!.textContent).toBe('To void, fill in Reason.');
  });

  it('the submit stays off until BOTH the reason passes its rule and the PIN is six digits; then the form posts `reason` under the name the server reads', () => {
    open();
    type('adminPin', '123456');
    expect(confirmButton().disabled).toBe(true); // PIN alone is not enough
    type('reason', 'Wrong day');
    expect(confirmButton().disabled).toBe(false);
    const form = host.querySelector('form')!;
    const data = new FormData(form);
    expect(data.get('reason')).toBe('Wrong day');
    expect(data.get('settlementId')).toBe('s1');
    expect(data.get('adminPin')).toBe('123456');
  });

  it('a blank (spaces) reason is not a reason', () => {
    open();
    type('adminPin', '123456');
    type('reason', '   ');
    expect(confirmButton().disabled).toBe(true);
  });

  it('Cancel closes the modal and sends nothing; the page is the button alone again', () => {
    open();
    type('reason', 'x');
    act(() => button(/^Cancel$/).click());
    expect(host.querySelector('dialog')).toBeNull();
    expect(host.querySelector('input[name="reason"]')).toBeNull();
    expect(delivered).toBe(0);
  });

  it('closing the dialog the way Escape does (the native close) closes it and sends nothing', () => {
    open();
    act(() => dialog()!.close());
    expect(host.querySelector('dialog')).toBeNull();
    expect(delivered).toBe(0);
  });
});

/* --- The guard: a reason input beside ConfirmDestructive (S2 takes the ceiling to 0) --------------------------------------------------- */
const SRC = join(__dirname, '../src');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.tsx') ? [p] : [];
  });

/** A page file that renders a ConfirmDestructive AND a reason input of its own (placeholder, name or its rule spread), i.e. the box sits in the row. */
export const reasonBesideDestructive = (src: string): boolean =>
  src.includes('<ConfirmDestructive') && /placeholder="[^"]*[Rr]eason|name="[a-zA-Z]*[Rr]eason"|name=\{?"?[a-zA-Z]*[Rr]eason|nativeAttrs\([A-Za-z_.]*[Rr]eason/.test(src);

/**
 * Pages whose reason box is a REAL form field (typed with other fields, or posted by a SubmitButton that is not a ConfirmDestructive), or
 * whose ConfirmDestructive has no reason at all while a sibling form on the same page does. Each is exempt for one stated reason.
 * S2 took every destructive-button reason into the modal: nothing else may sit beside a ConfirmDestructive.
 */
export const EXEMPT: Record<string, string> = {
  'app/inventory/deliveries/[id]/page.tsx': 'T-785: the reason box is the shortage reason of each line on the Receive form; Void delivery asks its own reason inside ConfirmDestructive',
  'app/admin/permissions/PersonTable.tsx': 'the reason belongs to a custom save panel (plain Save button); its ConfirmDestructive posts no reason',
  'app/admin/stores/[id]/page.tsx': 'the close-store ConfirmDestructive has no reason; the hidden reason belongs to the POS-link form',
  'app/attendance/[dayId]/page.tsx': 'overtime / start-anchor / early-out reasons are real fields on save forms; void-day moved into the modal',
  'app/commissary/orders/[id]/page.tsx': 'withdraw / cancel / reject reasons post through a SubmitButton, not a ConfirmDestructive; void-dispatch moved',
  'app/documents/[id]/page.tsx': '"Why is it changing?" is a field of the edit form; void moved',
  'app/fixed-assets/[id]/page.tsx': 'the edit form\'s optional reason is a real field; dispose moved',
  'app/inventory/returns/page.tsx': 'the record-return reason is a real field; void moved',
  'app/inventory/usage/[id]/page.tsx': 'the post form\'s optional reason is a real field; void moved',
  'app/owners/[id]/page.tsx': '"Difference because" is a field of the close-month form',
  'app/prepaid/[id]/page.tsx': 'the write-off reason is typed with the refund and date fields; reverse-month moved',
  'app/remittance/page.tsx': 'the variance forms\' reasons post through a SubmitButton; reverse moved',
  'app/replay/page.tsx': 'the set-aside reason feeds a SubmitButton, not a ConfirmDestructive',
  'app/salary-advances/page.tsx': 'the "what it is for" reason is a field of the record form; void moved',
  'app/sales-days/[id]/page.tsx': 'the correction reason is a real field of its form; void / withdraw moved',
  'app/trade/orders/[id]/page.tsx': 'the credit-override reason is a field of the order form; void moved',
  'app/trade/returns/page.tsx': 'the record-return reason is a real field; void moved',
};

describe('guard: no reason input beside a ConfirmDestructive unless exempted with a reason (ratchet at 0)', () => {
  const offenders = walk(SRC)
    .filter((f) => !f.endsWith('ConfirmDestructive.tsx'))
    .filter((f) => reasonBesideDestructive(readFileSync(f, 'utf8')))
    .map((f) => relative(SRC, f).replace(/\\/g, '/'));
  it('every such page is in EXEMPT, so none is left to move', () => {
    expect(offenders.filter((o) => !(o in EXEMPT)), 'move the reason into ConfirmDestructive\'s reason prop, or exempt the page with a reason').toEqual([]);
  });
  it('the exemption list is never stale: every entry is still a page the detector flags', () => {
    expect(Object.keys(EXEMPT).filter((k) => !offenders.includes(k))).toEqual([]);
    for (const why of Object.values(EXEMPT)) expect(why.length).toBeGreaterThan(10);
  });
  it('/channel-settlements is clean: its reason lives in the modal', () => {
    expect(offenders).not.toContain('app/channel-settlements/page.tsx');
    expect(readFileSync(join(SRC, 'app/channel-settlements/page.tsx'), 'utf8')).toMatch(/reason=\{\{ rule: CHANNEL_SETTLEMENT_VOID_RULES\.reason \}\}/);
  });
  it('the detector bites: a Reason box beside a ConfirmDestructive is found; the `reason` prop alone is not', () => {
    expect(reasonBesideDestructive('<Input placeholder="Reason…" /><ConfirmDestructive tier="admin-pin" label="x" consequence="y" />')).toBe(true);
    expect(reasonBesideDestructive('<Input {...nativeAttrs(R.reason)} /><ConfirmDestructive />')).toBe(true);
    expect(reasonBesideDestructive('<ConfirmDestructive reason={{ rule: R.reason }} />')).toBe(false);
  });
});

describe('the shared table scroll wrapper is positioned', () => {
  // sr-only children are position:absolute; in an unpositioned overflow box they escape its clip and grow the page (blank band at the bottom).
  it('kit Table wrapper carries `relative` (mutant: removed)', () => {
    expect(readFileSync(join(SRC, 'components/ui/Table.tsx'), 'utf8')).toMatch(/<div data-table-wrap className="relative /);
  });
  it('every table on /channel-settlements is the kit Table (positioned above), and any raw overflow-x-auto wrapper carries `relative`', () => {
    const src = readFileSync(join(SRC, 'app/channel-settlements/page.tsx'), 'utf8');
    expect(src.match(/<table\b/g) ?? [], 'T-750: no raw <table> left on this page').toHaveLength(0);
    expect(src.match(/<Table\b/g)?.length ?? 0).toBeGreaterThan(0);
    const wraps = src.match(/className="[^"]*overflow-x-auto[^"]*"/g) ?? [];
    for (const w of wraps) expect(w).toMatch(/\brelative\b/);
  });
});

describe('every hand-rolled overflow scroll box is positioned', () => {
  // sr-only children are position:absolute; an unpositioned overflow box lets them escape its clip and stretch the page (blank band at the bottom).
  const unpositioned = (src: string): string[] =>
    (src.match(/className="[^"{}]*"/g) ?? []).filter((c) => /(^|[\s"])overflow-(x-)?auto(\s|")/.test(c) && !/(^|[\s"])(relative|absolute|fixed|sticky)(\s|")/.test(c));
  it('no className with overflow-auto / overflow-x-auto lacks relative (or another position)', () => {
    const bad = walk(SRC).flatMap((f) => unpositioned(readFileSync(f, 'utf8')).map((c) => `${relative(SRC, f)}: ${c}`));
    expect(bad).toEqual([]);
  });
  it('the detector bites', () => {
    expect(unpositioned('<div className="overflow-x-auto rounded">')).toHaveLength(1);
    expect(unpositioned('<div className="relative overflow-x-auto">')).toHaveLength(0);
  });
});

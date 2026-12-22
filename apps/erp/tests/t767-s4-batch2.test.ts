/**
 * T-767 S4 batch 2: (A) the long muted paragraphs outside Menu moved into SignalTips, words unchanged; (B) a long plain-text Banner
 * (error, warning, info) shows its first sentence and holds the rest in a tip, while the live region still carries the whole message.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Banner, splitBannerText } from '../src/components/ui/Banner';
import { FlashBanner } from '../src/components/ui/FlashBanner';

const LONG_ERR =
  'The amount asked is over the limit set for this store. Ask a manager to raise the limit in Business rules, then try again; nothing was saved.';
const FIRST = 'The amount asked is over the limit set for this store.';
const REST = 'Ask a manager to raise the limit in Business rules, then try again; nothing was saved.';
const html = (p: Record<string, unknown>, ...kids: unknown[]) => renderToStaticMarkup(createElement(Banner as never, p as never, ...(kids as never[])));
const plain = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();
const alertRegion = (h: string, role: string) => new RegExp(`<div role="${role}"[^>]*>([^]*)</div>$`).exec(h)?.[1] ?? '';

describe('Banner: a long plain-text message shows its first sentence and a tip', () => {
  it('splitBannerText: first sentence needs 20 characters before its stop; short text and no split point stay whole', () => {
    expect(splitBannerText('Short.')).toBeNull();
    expect(splitBannerText('x'.repeat(95))).toBeNull();
    expect(splitBannerText(LONG_ERR)).toEqual([FIRST, REST]);
    expect(splitBannerText(`No. ${'y'.repeat(60)}. Then more words follow here, more than enough.`)?.[0]).toBe(`No. ${'y'.repeat(60)}.`);
    expect(splitBannerText(`Was it saved? ${'z'.repeat(90)}`)).toBeNull(); // 12 chars before the "?"
  });
  it('error: first sentence visible, rest in an error tip labelled "More about this"', () => {
    const h = html({ tone: 'error' }, LONG_ERR);
    expect(h).toContain('role="alert"');
    expect(h).toContain('aria-label="Error: More about this"');
    expect(h).toMatch(new RegExp(`${FIRST} <span class="sr-only">`));
    expect(h).toMatch(/<span id="[^"]+" role="tooltip"[^>]*hidden="">Ask a manager to raise the limit in Business rules/);
  });
  it('the alert region contains the full message (sr-only copy of the rest), so it is announced whole', () => {
    const region = plain(alertRegion(html({ tone: 'error' }, LONG_ERR), 'alert'));
    expect(region).toContain(FIRST);
    expect(region).toContain(REST);
  });
  it('warning and info split with their own tip kind; success, JSX children and `full` never split', () => {
    expect(html({ tone: 'warning' }, LONG_ERR)).toContain('aria-label="Warning: More about this"');
    expect(html({ tone: 'info' }, LONG_ERR)).toContain('aria-label="Help: More about this"');
    expect(html({ tone: 'success' }, LONG_ERR)).not.toContain('role="tooltip"');
    expect(html({ tone: 'error', full: true }, LONG_ERR)).not.toContain('role="tooltip"');
    expect(html({ tone: 'error', full: true }, LONG_ERR)).toContain(LONG_ERR);
    const jsx = renderToStaticMarkup(createElement(Banner as never, { tone: 'error' } as never, createElement('b', null, LONG_ERR)));
    expect(jsx).not.toContain('role="tooltip"');
    const parts = renderToStaticMarkup(createElement(Banner as never, { tone: 'error' } as never, 'Some fields could not be filled in from the records: ', 'a, b', '. Type the value in, or delete the sentence, before issuing.'));
    expect(parts).not.toContain('role="tooltip"');
  });
  it('short text is unchanged', () => {
    const h = html({ tone: 'error' }, 'Amount is required');
    expect(h).toContain('Amount is required');
    expect(h).not.toContain('role="tooltip"');
  });
  it('the "Go to <field>" link stays visible after the tip', () => {
    const h = html({ tone: 'error', fieldId: 'amount', fieldLabel: 'Amount' }, LONG_ERR);
    expect(h).toMatch(/<a [^>]*href="#amount"[^>]*>Go to Amount<\/a>/);
    expect(h.indexOf('role="tooltip"')).toBeLessThan(h.indexOf('Go to Amount'));
  });
  it('FlashBanner: a long refusal flash goes through Banner and splits; `full` passes down', () => {
    const f = renderToStaticMarkup(createElement(FlashBanner as never, { flash: { error: LONG_ERR } } as never));
    expect(f).toContain('role="alert"');
    expect(f).toContain('role="tooltip"');
    const g = renderToStaticMarkup(createElement(FlashBanner as never, { flash: { error: LONG_ERR }, full: true } as never));
    expect(g).not.toContain('role="tooltip"');
    expect(g).toContain(LONG_ERR);
  });
  it('detail prop hides extra JSX-banner explanation inside a tip while keeping it in sr-only', () => {
    const h = renderToStaticMarkup(
      createElement(Banner as never, { tone: 'warning', detail: 'Extra context.' } as never, createElement('strong', null, 'Lead.')),
    );
    expect(h).toContain('<strong>Lead.</strong>');
    expect(h).toContain('aria-label="Warning: More about this"');
    expect(h).toContain('<span class="sr-only">Extra context.</span>');
    expect(h).toMatch(/<span id="[^"]+" role="tooltip"[^>]*hidden="">Extra context\.<\/span>/);
  });
  it('detail prop renders inline with no tip when full is set', () => {
    const h = renderToStaticMarkup(
      createElement(Banner as never, { tone: 'warning', full: true, detail: 'Extra context.' } as never, createElement('strong', null, 'Lead.')),
    );
    expect(h).toContain('<strong>Lead.</strong>');
    expect(h).toContain('Extra context.');
    expect(h).not.toContain('role="tooltip"');
  });
});

describe('every Banner in the out-of-scope surfaces keeps its whole text', () => {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
  const files = ['pos/till/page.tsx', 'pos/_orders/Orders.tsx', 'clock/page.tsx', 'tablet-setup/TabletSetupForm.tsx', 'sign-in/EmailSignInForm.tsx', 'staff/page.tsx', 'settings/tablets/page.tsx'];
  it.each(files)('%s: no <Banner> or <FlashBanner> without `full`', (f) => {
    const src = readFileSync(resolve(app, f), 'utf8');
    const tags = [...src.matchAll(/<(Banner|FlashBanner)(?=[\s>])[^>]*/g)];
    expect(tags.length).toBeGreaterThan(0);
    for (const t of tags) expect(t[0], f).toMatch(/\bfull\b/);
  });
});

describe('source: batch 2 paragraphs moved verbatim into a SignalTip', () => {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
  const insideTip = (file: string, snippet: string) =>
    [...readFileSync(resolve(app, file), 'utf8').matchAll(/<SignalTip\b[^>]*>([^]*?)<\/SignalTip>/g)].some((m) => m[1]!.replace(/\s+/g, ' ').includes(snippet));
  const cases: Array<[string, string]> = [
    ['payroll/page.tsx', 'Hours count in half-hour steps. Anything under half an hour is not paid.'],
    ['settings/ai-hub/page.tsx', 'Number 1 is tried first. If it times out, is rate-limited or is down, number 2 answers'],
    ['documents/[id]/page.tsx', 'It stays in the register marked void, and its print says VOID.'],
    ['settings/social/page.tsx', 'subscribe to the field <code>messages</code>.'],
    ['commissary/discrepancies/page.tsx', 'Correcting this is a reversal plus a new resolution, never an edit.'],
  ];
  it.each(cases)('%s: "%s" is inside a tip', (file, snippet) => {
    expect(insideTip(file, snippet)).toBe(true);
  });
  it('what never hides stays visible: the go-live pack (print), the after-setup steps, the empty states', () => {
    expect(readFileSync(resolve(app, 'reports/dual-run/pack/page.tsx'), 'utf8')).toMatch(/<p className="mt-1 text-sm text-muted">\s*Only the newest report/);
    expect(readFileSync(resolve(app, 'partners/setup/SetupForm.tsx'), 'utf8')).toMatch(/<p className="text-sm text-muted">\s*Next: load the master data/);
    expect(readFileSync(resolve(app, 'prices/page.tsx'), 'utf8')).toMatch(/<p className="text-sm text-muted">You do not hold the right to change prices/);
    // privacy notices and the AI-draft step stay visible, never inside a tip
    expect(readFileSync(resolve(app, 'franchise/LookForms.tsx'), 'utf8')).toMatch(/<p className="text-sm text-muted">\{name\} will see that you looked/);
    expect(readFileSync(resolve(app, 'licensees/sales/SalesLookForm.tsx'), 'utf8')).toMatch(/<p className="text-sm text-muted">You see their sales only/);
    expect(readFileSync(resolve(app, 'inbox/[id]/page.tsx'), 'utf8')).toMatch(/<p className="text-sm text-muted">The AI drafted this reply\. Check the facts/);
  });
});

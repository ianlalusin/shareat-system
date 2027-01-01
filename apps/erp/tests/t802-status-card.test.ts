/**
 * T-802 - the status card and the page description behind the circle. `createElement`, not JSX: the unit glob only matches `.test.ts`.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PageHeader } from '../src/components/shell/Page';
import { StatusCard } from '../src/components/ui/StatusCard';
import { salesDayStatus, type StoreStatus } from '../src/app/sales-days/status';

const store = (o: Partial<StoreStatus> & { id: string; name: string }): StoreStatus => ({ toVerify: 0, noSales: [], notes: [], ...o });
const input = { importLine: 'Import: ran today, 1 new day, no errors', importShort: 'Import ok', carry: '', onePicked: false };

describe('StatusCard', () => {
  it('draws nothing without lines', () => {
    expect(renderToStaticMarkup(createElement(StatusCard, { summary: 's', short: 's', lines: [] }))).toBe('');
  });
  it('is closed at first: a button that controls the hidden list', () => {
    const html = renderToStaticMarkup(createElement(StatusCard, { summary: 'Long', short: 'Short', lines: [{ name: 'Store A', text: 'x' }] }));
    const id = /aria-controls="([^"]*)"/.exec(html)?.[1] ?? 'missing';
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(new RegExp(`<ul id="${id.replace(/[^\w-]/g, '.')}" hidden=""`));
    expect(html).toContain('Long');
    expect(html).toContain('Short');
  });
});

describe('PageHeader', () => {
  const header = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(PageHeader, { title: 'Sales days', ...props }));

  it('puts the explanation behind the circle and keeps the h1 to its own words', () => {
    const html = header({ description: 'What it is for.' });
    expect(html).toMatch(/<h1 [^>]*>Sales days<\/h1>/);
    expect(html).toMatch(/role="tooltip"[^>]*hidden=""[^>]*>What it is for\./);
    expect(html).not.toContain('line-clamp');
  });
  it('keeps record data visible', () => {
    expect(header({ live: 'Store A' })).toMatch(/<p [^>]*>Store A<\/p>/);
  });
  it('draws the status between the title and the buttons, and without buttons in the same row', () => {
    const status = { summary: 's', short: 's', lines: [{ text: 'line' }] };
    const html = header({ status, actions: createElement('a', { href: '/x' }, 'Go') });
    const at = (s: string) => html.indexOf(s);
    expect(at('<h1')).toBeLessThan(at('data-status-card'));
    expect(at('data-status-card')).toBeLessThan(at('data-wrap-actions'));
    expect(header({ status })).toContain('data-sticky-header');
    expect(header({ status: { summary: '', short: '', lines: [] } })).not.toContain('data-sticky-header');
  });
});

describe('salesDayStatus', () => {
  const a = store({ id: 'a', name: 'Store A', toVerify: 17, oldest: { id: 'd1', date: '2020-12-01' } });
  const b = store({ id: 'b', name: 'Store B', toVerify: 4 });

  it('all stores: a total, one line per store, the import line last', () => {
    const card = salesDayStatus({ ...input, stores: [a, b, store({ id: 'c', name: 'Store C' })] });
    expect(card.summary).toBe('21 days to verify at 2 stores');
    expect(card.short).toBe('21 to verify');
    expect(card.lines.map((l) => l.name ?? l.text)).toEqual(['Store A', 'Store B', 'Import: ran today, 1 new day, no errors']);
    expect(card.lines[0]).toMatchObject({ text: '17 days to verify', href: '/sales-days?status=unverified&store=a', more: { text: 'oldest Dec 1, 2020', href: '/sales-days/d1?' } });
  });
  it('one store picked: its line is the summary', () => {
    expect(salesDayStatus({ ...input, onePicked: true, stores: [a] }).summary).toBe('Store A: 17 days to verify, oldest Dec 1, 2020');
  });
  it('a day that is not an imported one is still named', () => {
    const typed = store({ id: 'a', name: 'Store A', oldest: { id: 'd1', date: '2020-12-01' } });
    const card = salesDayStatus({ ...input, carry: 'store=a', stores: [typed] });
    expect(card.lines[0]).toMatchObject({ text: 'Dec 1, 2020 is not verified', href: '/sales-days/d1?store=a' });
    expect(card.summary).toBe('Days to verify at 1 store');
  });
  it('closed dates are listed, many are ranged, and nothing to say leaves the import line', () => {
    const closed = (noSales: string[]) => salesDayStatus({ ...input, stores: [store({ id: 'a', name: 'A', noSales })] }).lines[0]!.text;
    expect(closed(['2020-12-03', '2020-12-04'])).toBe('no POS sales on Dec 3, 2020, Dec 4, 2020');
    expect(closed(['2020-12-01', '2020-12-02', '2020-12-03', '2020-12-04'])).toBe('no POS sales on 4 days, Dec 1, 2020 to Dec 4, 2020');
    expect(salesDayStatus({ ...input, stores: [] })).toMatchObject({ summary: input.importLine, short: 'Import ok' });
    expect(salesDayStatus({ ...input, importLine: null, importShort: null, stores: [] }).lines).toEqual([]);
  });
});

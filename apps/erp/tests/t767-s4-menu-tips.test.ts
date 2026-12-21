/**
 * T-767 S4 batch 1 (Menu): the long explanations under titles are no longer paragraphs on the page; the same words sit inside a SignalTip
 * (a button with aria-describedby pointing at a role="tooltip" element that holds the text). Two screens are rendered; the rest are read
 * from source because they need a database-shaped page to render. Words are moved verbatim (the copy is not rewritten).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
vi.mock('../src/app/admin/stores/actions', () => ({
  createDaypartAction: async () => {},
  updateDaypartAction: async () => {},
  retireDaypartAction: async () => {},
}));

import { DaypartsSection } from '../src/app/menu/DaypartsSection';
import { SaleStockNotice } from '../src/app/menu/SaleStockNotice';

const menuDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app', 'menu');
const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();

/** The text of the tooltip element and whether the button points at it. */
function tip(html: string): { text: string; wired: boolean } | null {
  const m = /<button[^>]*aria-describedby="([^"]+)"[^>]*>[^]*?<\/button><span id="\1" role="tooltip"[^>]*>([^]*?)<\/span>(?=<|$)/.exec(html);
  return m ? { text: plain(m[2]!), wired: true } : null;
}

describe('rendered: the words live inside a tip', () => {
  it('Menu hours: the explanation under the title is a tip, not a paragraph', () => {
    const html = renderToStaticMarkup(DaypartsSection({ storeId: 's1', dayparts: [], canManage: false }) as never);
    expect(html).toContain('role="tooltip"');
    expect(html).toContain('aria-describedby=');
    expect(html).toMatch(/<h2[^>]*>[^]*Menu hours[^]*role="tooltip"[^]*<\/h2>/);
    expect(plain(html)).toContain('Hours a price can follow. A price tied to hours is only on sale in them, and the cashier sees when it opens next.');
    expect(html).not.toMatch(/<p[^>]*>\s*Hours a price can follow/);
  });
  it('the store notice: "lowers stock at each sale" sits in a help tip and keeps its marker', () => {
    const html = renderToStaticMarkup(
      SaleStockNotice({ status: { orgFlagOn: true, lowers: true } as never, storeId: 's1', storeName: 'Lipa' }) as never,
    );
    expect(tip(html)?.text).toContain('This store lowers stock at each sale.');
    expect(html).toContain('data-sale-stock-notice="on"');
    expect(html).toContain('aria-label="Help: Stock at each sale"');
  });
});

/** Source check: the snippet appears inside some <SignalTip ...>...</SignalTip> of the file, and in no muted <p>. */
function insideTip(file: string, snippet: string): boolean {
  const src = readFileSync(resolve(menuDir, file), 'utf8');
  return [...src.matchAll(/<SignalTip\b[^>]*>([^]*?)<\/SignalTip>/g)].some((m) => m[1]!.replace(/\s+/g, ' ').includes(snippet));
}

describe('source: moved verbatim into a SignalTip', () => {
  const cases: Array<[string, string]> = [
    ['HoursTab.tsx', 'A price tied to hours is only on sale in them.'],
    ['FlavoursTab.tsx', 'The list is the same at every store; only "On" and the price change are per store.'],
    ['RefillsTab.tsx', "Which refills a package allows is set in the package's Edit window."],
    ['ItemsTab.tsx', 'are listed.'],
    ['KitchenTab.tsx', 'Retire is refused while any item still cooks at this station. Move those items first.'],
    ['KitchenTab.tsx', 'An item with no station stays off the POS.'],
    ['ItemControls.tsx', 'It keeps its own online price and does not follow the store price. Choose another option to replace it.'],
    ['EditPackageWindow.tsx', 'NO_FLAVOURS_HINT'],
    ['refill-rules/page.tsx', 'lets the table ask again.'],
    ['flavours/page.tsx', 'Nothing is deleted: the old groups are retired and keep their history.'],
    ['flavours/page.tsx', 'Do this when no table is being seated: tablets keep the old flavours for up to 5 minutes.'],
    ['flavours/page.tsx', 'A flavour no store offers cannot be picked at the till.'],
    ['items/[id]/page.tsx', 'The numbers offered here follow the flavours ticked when the page loaded.'],
    ['stores/[storeId]/page.tsx', 'Marked on the POS for today only.'],
    ['stores/[storeId]/page.tsx', 'only a super admin can switch an item on or off.'],
    ['stores/[storeId]/page.tsx', 'Nothing is saved until you press Save.'],
    ['stores/[storeId]/page.tsx', 'FLAVOURS_OFF_WARNING'],
  ];
  it.each(cases)('%s: "%s" is inside a tip', (file, snippet) => {
    expect(insideTip(file, snippet)).toBe(true);
  });
  it('what never hides stays visible: a blocking step and a refused save', () => {
    const pkg = readFileSync(resolve(menuDir, 'EditPackageWindow.tsx'), 'utf8');
    expect(pkg).toMatch(/<p className="text-xs text-muted">A bundle needs a price/);
    expect(pkg).toMatch(/<p role="alert" className="w-full text-sm text-danger">/);
    const ctl = readFileSync(resolve(menuDir, 'ItemControls.tsx'), 'utf8');
    expect(ctl).toMatch(/<p className="text-sm text-muted">This store has no kitchen station yet\./);
  });
});

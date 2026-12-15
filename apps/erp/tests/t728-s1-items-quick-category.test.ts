import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureRedirect, resetJar } from './helpers/flash-jar';

/**
 * T-728 S1 - the items list leads with the Code column and carries a quick Category editor that posts to the item's one save and
 * returns to the same kind chip, search and row.
 * Mutants: Item moved back before Code; the form posts to another action; the return fields (`returnList`, `retKind`, `retQ`) dropped;
 * `q` or an item kind removed from the nav shapes; the `item-<uuid>` anchor refused.
 */

vi.mock('next/headers', async () => (await import('./helpers/flash-jar-core')).nextHeadersMock());
vi.mock('next/navigation', async () => (await import('./helpers/flash-jar-core')).nextNavigationMock());

const page = readFileSync('apps/erp/src/app/items/page.tsx', 'utf8');
const actions = readFileSync('apps/erp/src/app/items/actions.ts', 'utf8');

describe('the items table', () => {
  it('Code is the first column and Item the second, then Barcode. Mutant: the old order returns', () => {
    const heads = [...page.slice(page.indexOf('<thead>'), page.indexOf('</thead>')).matchAll(/<th scope="col"[^>]*>([^<]+)</g)].map((m) => m[1]);
    expect(heads.slice(0, 5)).toEqual(['Code', 'Item', 'Barcode', 'Kind', 'Category']);
  });

  it('the Category cell is an EditableRecord on saveItemAction that carries the opened values and the way back. Mutant: a field is dropped', () => {
    const at = page.indexOf('<EditableRecord');
    const rec = page.slice(at, page.indexOf('</EditableRecord>', at));
    expect(rec).toContain('action={saveItemAction}');
    for (const key of ['itemId', 'returnList', 'retKind', 'retQ', 'o_expenseCategoryId', 'o_expenseSubcategoryId']) expect(rec, key).toMatch(new RegExp(`\\b${key}:`));
    expect(rec).toContain('name="expenseCategoryId"');
    expect(rec).toContain('<SubcategorySelect');
    expect(page).toContain('id={`item-${i.id}`}');
  });

  it('the action returns a list save to /items with the kind, the search and the row. Mutant: it returns to the item page', () => {
    expect(actions).toMatch(/const onList = has\('returnList'\)/);
    expect(actions).toContain("if (onList) return await redirectWithFlash('/items', listNav, { ok: message }, rowAnchor)");
    expect(actions).toContain("if (onList) return await redirectWithFlash('/items', listNav, { error: sentence }, rowAnchor)");
  });
});

describe('the way back keeps the view', () => {
  const ITEM = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';
  type FlashMod = typeof import('../src/lib/flash');
  let flash: FlashMod;
  beforeAll(async () => {
    process.env = { ...process.env, DATABASE_URL: 'postgresql://postgres:pw@localhost:5435/shareat_dev', SESSION_SECRET: 'x'.repeat(48), APP_TIMEZONE: 'Asia/Manila' } as unknown as NodeJS.ProcessEnv;
    const specifier = '@/lib/flash';
    flash = (await import(/* @vite-ignore */ specifier)) as FlashMod;
  }, 60_000);
  beforeEach(() => resetJar());

  it('/items?kind=<item kind>&q=<search>&f=..#item-<uuid>', async () => {
    const signal = await captureRedirect(() => flash.redirectWithFlash('/items', { kind: 'meat_sliced', q: 'pork belly' }, { ok: 'Saved: Expense category.' }, { anchor: `item-${ITEM}` }));
    const u = new URL(signal.url, 'http://x.test');
    expect(u.pathname).toBe('/items');
    expect(u.searchParams.get('kind')).toBe('meat_sliced');
    expect(u.searchParams.get('q')).toBe('pork belly');
    expect(u.searchParams.get('f')).toBeTruthy();
    expect(u.hash).toBe(`#item-${ITEM}`);
  });

  it('a search with a control character is dropped, not carried', async () => {
    const signal = await captureRedirect(() => flash.redirectWithFlash('/items', { q: 'a\nb' }, { ok: 'x' }));
    expect(new URL(signal.url, 'http://x.test').searchParams.has('q')).toBe(false);
  });
});

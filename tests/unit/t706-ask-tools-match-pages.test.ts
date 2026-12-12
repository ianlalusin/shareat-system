import { describe, expect, it } from 'vitest';
import { capabilitiesForRoute } from '../../apps/erp/src/lib/route-capability';
import { toolCapabilities } from '../../packages/domain/src/ask-erp/tools';

/**
 * T-706 R1/R4 - the assistant may read any report the asking user can open in the ERP, and nothing more. This guard keeps that true:
 * every Ask ERP tool is listed here against the page it mirrors, and the capability that gates the tool must be the capability that gates the page.
 *   - a tool with no row here fails (a new tool cannot ship without naming its page);
 *   - a row for a tool that no longer exists fails;
 *   - a tool whose capability differs from its page's fails. Where the page is open to ANY of a list of capabilities (a list page such as /inventory), the tool may use one
 *     of them (narrower than the page), never a word outside the list.
 * `page: null` is a tool that reads no ERP page (the knowledge search and the store list), so it needs no capability.
 */
const TOOL_PAGES: Readonly<Record<string, { page: string | null }>> = {
  searchKnowledge: { page: null },
  listMyStores: { page: null },
  costDrivers: { page: '/reports/expense-items' },
  incomeStatement: { page: '/reports/income-statement' },
  storeComparison: { page: '/reports/store-comparison' },
  salesRollup: { page: '/reports/sales-rollup' },
  budgetVsActual: { page: '/budgets' },
  openFindings: { page: '/findings' },
  lowStock: { page: '/inventory/low-stock' },
  unpaidLiabilities: { page: '/liabilities/unpaid' },
  balanceSheet: { page: '/reports/balance-sheet' },
  trialBalance: { page: '/reports/trial-balance' },
  cashFlow: { page: '/reports/cash-flow' },
  apAging: { page: '/reports/ap-aging' },
  arAging: { page: '/reports/ar-aging' },
};

describe('T-706 R4: every Ask ERP tool is gated by exactly its page\'s capability', () => {
  const tools = toolCapabilities();

  it('every tool has a page mapping, and every mapping has a tool [kills: a tool that ships with no page named]', () => {
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(TOOL_PAGES).sort());
  });

  it('a tool\'s capability is its page\'s capability (never wider, never another word) [kills: a tool gated more loosely than the page it mirrors]', () => {
    for (const t of tools) {
      const row = TOOL_PAGES[t.name];
      expect(row, `${t.name} has no page mapping`).toBeDefined();
      if (row?.page === null) {
        expect(t.cap, `${t.name} reads no page, so it must be open`).toBeNull();
        continue;
      }
      const pageCaps = capabilitiesForRoute(row?.page ?? '');
      expect(pageCaps.length, `${t.name}: ${row?.page} is not gated by a capability`).toBeGreaterThan(0);
      expect(t.cap, `${t.name} must name a capability`).not.toBeNull();
      if (pageCaps.length === 1) expect(t.cap, `${t.name} vs ${row?.page}`).toBe(pageCaps[0]);
      else expect(pageCaps, `${t.name} vs ${row?.page}`).toContain(t.cap);
    }
  });
});

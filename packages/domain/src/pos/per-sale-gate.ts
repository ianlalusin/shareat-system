/**
 * T-673 S1/S2: the ONE question "does a sale at this store, on this business date, lower stock itself?" - a leaf file (no stock imports) so the stock ledger's hook
 * (`stock/record-movement.ts`) and the auto sold-out evaluator (`stock/auto-sold-out.ts`) can ask it without an import cycle through `pos/sale-usage.ts`
 * (which still re-exports it: the pull, the auto-post and the screen ask through `sale-usage`).
 */
import { posV2Repo, type Tx } from '@shareat/db';
import { ruleValue } from '../business-rules/rules';
import { storeReadsMenuRules } from './depletion-source';

/**
 * Whether a sale at this store on this business date lowers stock itself: the org flag is On for that date, the store reads its stock usage from
 * the menu rules, and its new POS is live from a date on or before it. Read-only; the pull, the auto-post and the screen ask the same question.
 */
export async function lowersStockAtEachSale(tx: Tx, orgId: string, storeId: string, businessDate: string): Promise<boolean> {
  if (!(await ruleValue(tx, orgId, 'stock.lower_at_each_sale', businessDate)).flag()) return false;
  if (!(await storeReadsMenuRules(tx, storeId))) return false;
  const pos = await posV2Repo.getPosStore(tx, orgId, storeId);
  return pos?.mode === 'live' && pos.liveFrom !== null && String(pos.liveFrom).localeCompare(businessDate) <= 0;
}

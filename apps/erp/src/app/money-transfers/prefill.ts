import { parseBusinessDate } from '@shareat/core/datetime';
import { compare, money, ZERO } from '@shareat/core/money';

export interface TransferPrefill {
  readonly fromMoneyAccountId: string;
  readonly toMoneyAccountId: string;
  readonly amountOut: string;
  readonly transferDate: string;
}

export interface PrefillQuery {
  readonly store?: string;
  readonly from?: string;
  readonly to?: string;
  readonly amount?: string;
  readonly date?: string;
}

interface UsableAccount {
  readonly id: string;
  readonly storeId: string;
}

const POSITIVE_DECIMAL = /^\d{1,12}(?:\.\d{1,2})?$/;

export function hasTransferPrefillQuery(sp: PrefillQuery): boolean {
  return Boolean(sp.from || sp.to || sp.amount || sp.date);
}

/**
 * T-777 S9: server-side validation for `/money-transfers` URL prefill (e.g. from the remittance
 * page's "Top up" button). Both accounts must belong to the viewer's `usable` set (already
 * narrowed by `transfer_funds`), share the same store (and match `store` / `storeIds` when
 * scoped), and `amount` must be a valid positive 2dp decimal. Any failure yields `null` so the
 * modal opens an empty form.
 */
export function resolveTransferPrefill(
  sp: PrefillQuery,
  ctx: {
    readonly usable: readonly UsableAccount[];
    readonly storeIds: readonly string[] | undefined;
    readonly today: string;
  },
): TransferPrefill | null {
  const fromId = sp.from?.trim() ?? '';
  const toId = sp.to?.trim() ?? '';
  const rawAmount = sp.amount?.trim() ?? '';
  const rawDate = sp.date?.trim() ?? '';

  if (!fromId || !toId || fromId === toId) return null;
  if (!POSITIVE_DECIMAL.test(rawAmount)) return null;
  if (compare(money(rawAmount), ZERO) <= 0) return null;

  const byId = new Map(ctx.usable.map((a) => [a.id, a]));
  const fromAcct = byId.get(fromId);
  const toAcct = byId.get(toId);
  if (!fromAcct || !toAcct) return null;
  if (fromAcct.storeId !== toAcct.storeId) return null;
  if (sp.store && fromAcct.storeId !== sp.store) return null;
  if (ctx.storeIds && !ctx.storeIds.includes(fromAcct.storeId)) return null;

  let transferDate = ctx.today;
  if (rawDate) {
    try {
      transferDate = parseBusinessDate(rawDate);
    } catch {
      return null;
    }
  }

  return {
    fromMoneyAccountId: fromAcct.id,
    toMoneyAccountId: toAcct.id,
    amountOut: rawAmount,
    transferDate,
  };
}

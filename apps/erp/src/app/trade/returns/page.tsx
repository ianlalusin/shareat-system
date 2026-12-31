import Link from 'next/link';
import { and, desc, eq, sql as dsql } from 'drizzle-orm';
import { schema } from '@shareat/db';
import { compare, ZERO } from '@shareat/core/money';
import { customerCreditBalances, isPositiveQuantity, quantity, subtractQuantity } from '@shareat/domain';
import { packQuantityText, plainNumber } from '@shareat/domain/pack';
import { peso } from '../../../lib/format';
import { recordReturnAction, voidReturnAction } from './actions';
import { storePageScope } from '../../../lib/store-scope';
import { withOrgPrincipal } from '../../expenses/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, ConfirmDestructive, DialogActions, Field, FlashBanner, FormModal, Input, SwitchField, statusLabel, EmptyNote } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { RETURN_RECORD_RULES, RETURN_VOID_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { RETURN_RECORD } from './typed-forms';
import { formatBusinessDayLong } from '@shareat/core/datetime';

export const metadata = { title: 'Customer returns — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  ok?: string;
}

export default async function CustomerReturnsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/trade/returns', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Customer returns</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const { returnableLines, customers, credits, recent, moneyAccountId } = await withOrgPrincipal(actor.orgId, async (tx) => {
    // ⭐ Returnable = sold − already returned (posted only) — invariant 1's cap. Internal orders
    // cap at receivedQuantity (what the branch actually signed for, T-165's confirmReceipt);
    // external orders have no separate per-line receiving step from our side, so the cap is what
    // was fulfilled/sold.
    const lines = await tx.execute(dsql`
      select ol.id as line_id, o.id as order_id, o.customer_id, c.name as customer_name,
             c.counterparty_store_id, i.id as item_id, i.name as item_name, i.base_unit,
             ol.quantity, ol.rate, ol.fulfilled_quantity, ol.received_quantity, ol.pack_unit, ol.pack_size::text as pack_size, ol.pack_rate::text as pack_rate,
             coalesce((
               select sum(rl.quantity) from customer_return_lines rl
               join customer_returns r on r.id = rl.return_id
               where rl.trade_order_line_id = ol.id and r.status = 'posted'
             ), 0) as already_returned
      from trade_order_lines ol
      join trade_orders o on o.id = ol.order_id
      join customers c on c.id = o.customer_id
      join items i on i.id = ol.item_id
      where o.store_id = ${storeId} and o.status in ('dispatched', 'received')
      order by o.order_date desc
    `) as unknown as {
      line_id: string; order_id: string; customer_id: string; customer_name: string;
      counterparty_store_id: string | null; item_id: string; item_name: string; base_unit: string;
      quantity: string; rate: string; fulfilled_quantity: string | null; received_quantity: string | null;
      already_returned: string; pack_unit: string | null; pack_size: string | null; pack_rate: string | null;
    }[];

    const returnable = lines
      .map((l) => {
        // T-371 R4/C4 — stored quantities re-minted and subtracted/compared in scaled bigint, never as floats.
        const basis = l.counterparty_store_id
          ? quantity(l.received_quantity ?? '0')
          : quantity(l.fulfilled_quantity ?? l.quantity);
        const cap = subtractQuantity(basis, quantity(l.already_returned));
        return { ...l, cap, isInternal: l.counterparty_store_id !== null };
      })
      .filter((l) => isPositiveQuantity(l.cap));

    const recentReturns = await tx
      .select({
        id: schema.customerReturns.id,
        status: schema.customerReturns.status,
        treatment: schema.customerReturns.treatment,
        settlement: schema.customerReturns.settlement,
        reason: schema.customerReturns.reason,
        returnedOn: schema.customerReturns.returnedOn,
        customerId: schema.customerReturns.customerId,
      })
      .from(schema.customerReturns)
      .where(eq(schema.customerReturns.storeId, storeId))
      .orderBy(desc(schema.customerReturns.createdAt))
      .limit(15);

    // Only this store's customers (seen on a returnable line or a recent return here); the balance itself stays org-wide per customer.
    const seen = new Set<string>([...returnable.map((l) => l.customer_id), ...recentReturns.map((r) => r.customerId)]);
    const customerRows = (
      await tx
        .select({ id: schema.customers.id, name: schema.customers.name })
        .from(schema.customers)
        .where(eq(schema.customers.orgId, actor.orgId))
    ).filter((c) => seen.has(c.id));

    // T-602 S6-4: one grouped query for every customer's balance, not one per customer.
    const creditByCustomer = new Map<string, string>();
    const balances = await customerCreditBalances(tx, actor.orgId);
    for (const c of customerRows) {
      const bal = balances.get(c.id) ?? ZERO;
      if (compare(bal, ZERO) > 0) creditByCustomer.set(c.id, bal);
    }

    const [money] = await tx
      .select({ id: schema.moneyAccounts.id })
      .from(schema.moneyAccounts)
      .where(and(eq(schema.moneyAccounts.storeId, storeId), eq(schema.moneyAccounts.instrument, 'cash')))
      .limit(1);

    return {
      returnableLines: returnable, customers: customerRows, credits: creditByCustomer,
      recent: recentReturns, moneyAccountId: money?.id,
    };
  });

  const customerName = new Map(customers.map((c) => [c.id, c.name]));

  return (
    <Page density="table" className="">
      <PageHeader title="Customer returns" description={<>
        The goods come back, and the customer holds a credit or takes cash. A return from one of our own stores
        to the commissary is never a credit.
      </>} actions={
        <Link data-screen-return href="/trade/orders" className="text-sm underline underline-offset-4">
          Trade orders
        </Link>
      } />

      <FlashBanner flash={sp} suppress={returnableLines.some((l) => typedFor(sp, RETURN_RECORD, l.line_id, actor.personId) !== null)} />

      {credits.size > 0 && (
        <section className="mt-8 rounded-lg border border-warning-ink bg-warning-soft p-4">
          <h2 className="text-sm font-medium">Spendable customer credit</h2>
          <ul className="mt-2 text-sm">
            {[...credits.entries()].map(([customerId, balance]) => (
              <li key={customerId} className="py-1">
                {customerName.get(customerId) ?? customerId}: ₱{balance}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-neutral-500">
            To spend it, pick the order when you record the next one, or use "Apply credit" on that order.
          </p>
        </section>
      )}

      <h2 className="mt-8 text-lg font-medium">Returnable lines</h2>
      {returnableLines.length === 0 ? (
        <div className="mt-2"><EmptyNote>Nothing dispatched at this store has any quantity left to return.</EmptyNote></div>
      ) : (
        <div className="relative min-w-0 overflow-x-auto">
        <table className="mt-4 w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-neutral-300 text-left dark:border-neutral-700">
              <th className="py-2 pr-4 font-medium">Customer</th>
              <th className="py-2 pr-4 font-medium">Item</th>
              <th className="py-2 pr-4 text-right font-medium">Returnable</th>
              <th className="py-2 font-medium">Record</th>
            </tr>
          </thead>
          <tbody>
            {returnableLines.map((l) => {
              // T-767 S2b: a refused return reopens THIS line's window with what was typed (the action keeps it, keyed by the line id).
              const typed = typedFor(sp, RETURN_RECORD, l.line_id, actor.personId);
              const kept = typed?.kind === 'typed' ? typed.fields : {};
              const one = (name: string): string | undefined => {
                const v = kept[name];
                return typeof v === 'string' ? v : undefined;
              };
              return (
              <tr key={l.line_id} className="border-b border-neutral-200 align-top dark:border-neutral-800">
                <td className="py-2 pr-4">
                  {l.customer_name} {l.isInternal && <span className="text-xs text-neutral-500">(internal)</span>}
                </td>
                <td className="py-2 pr-4">
                  {l.item_name} <span className="text-xs text-neutral-500">({l.base_unit})</span>
                  {l.pack_size && (
                    <span className="block text-xs text-neutral-500">
                      Sold {packQuantityText(l.fulfilled_quantity ?? l.quantity, l.pack_size, l.pack_unit!, l.base_unit)}, {peso(l.pack_rate!)} per {l.pack_unit}
                    </span>
                  )}
                </td>
                <td className="py-2 pr-4 text-right tabular-nums">{l.pack_size ? `${plainNumber(l.cap)} ${l.base_unit}` : l.cap}</td>
                <td className="py-2">
                  <FormModal
                    trigger="Return"
                    triggerVariant="secondary"
                    triggerIcon={null}
                    triggerLabel={`Return: ${l.item_name} from ${l.customer_name}`}
                    title={`Return: ${l.item_name}`}
                    description={l.customer_name}
                    size="md"
                    defaultOpen={typed !== null}
                  >
                  {typed !== null && <FlashBanner flash={sp} />}
                  <CheckedForm rules={RETURN_RECORD_RULES} action={recordReturnAction} className="space-y-4">
                    <input type="hidden" name="store" value={storeId} />
                    <input type="hidden" name="tradeOrderId" value={l.order_id} />
                    <input type="hidden" name="tradeOrderLineId" value={l.line_id} />
                    <Field label={l.pack_size ? `Quantity returned (${l.base_unit})` : 'Quantity returned'} rule={RETURN_RECORD_RULES.quantity}>
                      <Input
                        {...nativeAttrs(RETURN_RECORD_RULES.quantity)}
                        defaultValue={one('quantity')}
                        placeholder={l.pack_size ? `up to ${plainNumber(l.cap)} ${l.base_unit}` : `up to ${l.cap}`}
                        inputMode="decimal"
                        className="w-full tabular-nums"
                      />
                    </Field>
                    <Field label="Reason for the return" rule={RETURN_RECORD_RULES.reason}>
                      <Input {...nativeAttrs(RETURN_RECORD_RULES.reason)} defaultValue={one('reason')} placeholder="reason" className="w-full" />
                    </Field>
                    {!l.isInternal && (
                      <SwitchField name="saleable" value="false" label="Unsellable" defaultOn={one('saleable') === 'false'} />
                    )}
                    {!l.isInternal && moneyAccountId && (
                      <span className="block text-xs text-neutral-600 dark:text-neutral-400">
                        <SwitchField name="refund" value="true" label="Cash refund" defaultOn={one('refund') === 'true'} />
                        <input type="hidden" name="moneyAccountId" value={moneyAccountId} />
                      </span>
                    )}
                    <DialogActions>
                      <SubmitButton variant="primary">
                        Return
                      </SubmitButton>
                    </DialogActions>
                  </CheckedForm>
                  </FormModal>
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      )}

      <h2 className="mt-8 text-lg font-medium">Recent</h2>
      {recent.length === 0 ? (
        <div className="mt-2"><EmptyNote>No returns recorded yet at this store.</EmptyNote></div>
      ) : (
        <div className="relative min-w-0 overflow-x-auto">
        <table className="mt-4 w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-neutral-300 text-left dark:border-neutral-700">
              <th className="py-2 pr-4 font-medium">Date</th>
              <th className="py-2 pr-4 font-medium">Customer</th>
              <th className="py-2 pr-4 font-medium">Treatment</th>
              <th className="py-2 pr-4 font-medium">Settlement</th>
              <th className="py-2 pr-4 font-medium">Status</th>
              <th className="py-2 font-medium">Action</th>
            </tr>
          </thead>
          <tbody>
            {recent.map((r) => (
              <tr key={r.id} className="border-b border-neutral-200 dark:border-neutral-800">
                <td className="py-2 pr-4">{formatBusinessDayLong(r.returnedOn)}</td>
                <td className="py-2 pr-4">{customerName.get(r.customerId) ?? r.customerId}</td>
                <td className="py-2 pr-4">{statusLabel(r.treatment)}</td>
                <td className="py-2 pr-4">{statusLabel(r.settlement)}</td>
                <td className="py-2 pr-4">
                  <Badge status={r.status} />
                </td>
                <td className="py-2">
                  {r.status === 'posted' && (
                    <CheckedForm rules={RETURN_VOID_RULES} action={voidReturnAction} className="flex items-center gap-1">
                      <input type="hidden" name="returnId" value={r.id} />
                      <input type="hidden" name="store" value={storeId} />
                      <ConfirmDestructive
                        tier="admin-pin"
                        label="Void customer return"
                        shortLabel="Void"
                        showLabel
                        consequence="Reverses this return and its posting. An administrator must approve with their own PIN."
                        reason={{ rule: RETURN_VOID_RULES.reason }}
                      />
                    </CheckedForm>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </Page>
  );
}

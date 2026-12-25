import Link from 'next/link';
import { and, asc, desc, eq, inArray, ne, sql as dsql } from 'drizzle-orm';
import { schema } from '@shareat/db';
import { compare, ZERO } from '@shareat/core/money';
import { isPositiveQuantity, quantity, subtractQuantity, supplierCreditBalances, toBaseUnits, waitingView } from '@shareat/domain';
import { recordReturnAction, refundCreditAction, voidReturnAction } from './actions';
import { storePageScope } from '../../../lib/store-scope';
import { withOrgPrincipal } from '../../expenses/lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page, PageHeader } from '@/components/shell/Page';
import { withFlash } from '@/lib/flash';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { Badge, Button, ConfirmDestructive, DataTable, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, RowActions } from '@/components/ui';
import { LinkRowBar } from '../ui';
import { CheckedForm } from '@/components/forms';
import { INVENTORY_REFUND_RULES, INVENTORY_RETURN_RULES, INVENTORY_RETURN_VOID_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';

export const metadata = { title: 'Supplier returns — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  ok?: string;
}

const BASIS_LABEL: Record<string, string> = { grni: 'Goods not yet billed', supplier_advance: 'Billed (supplier credit)', mixed: 'Mixed' };

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/inventory/returns', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;
  // T-488: minted per render and submitted back, so a double click is a replay of ONE posting and a second genuine
  // transaction on the same day carries its own id (the entry is keyed on it, never on the figures).
  const requestId = crypto.randomUUID();

  if (!storeId) {
    return (
      <Page density="table" className="">
        <h1 className="text-2xl font-semibold">Supplier returns</h1>
        <p className="mt-4 text-sm text-neutral-600">This organisation has no stores yet.</p>
      </Page>
    );
  }

  const [{ returnableLines, hidden, suppliers, credits, recent, locations, moneyAccountId }, may] = await Promise.all([
    withOrgPrincipal(actor.orgId, async (tx) => {
    // Returnable = received − already returned (posted only) — invariant 2's cap, rendered.
    const lines = await tx.execute(dsql`
      select dl.id as delivery_line_id, d.id as delivery_id, d.supplier_id, s.name as supplier_name,
             i.id as item_id, i.name as item_name, i.kind as item_kind, i.base_unit,
             dl.received_quantity, dl.conversion_factor, dl.location_id,
             coalesce((
               select sum(srl.quantity) from supplier_return_lines srl
               join supplier_returns sr on sr.id = srl.return_id
               where srl.delivery_line_id = dl.id and sr.status = 'posted'
             ), 0) as already_returned
      from delivery_lines dl
      join deliveries d on d.id = dl.delivery_id
      join suppliers s on s.id = d.supplier_id
      join items i on i.id = dl.item_id
      where d.store_id = ${storeId} and d.status = 'received' and d.kind = 'supplier'
      order by d.delivered_on desc
    `) as unknown as {
      delivery_line_id: string; delivery_id: string; supplier_id: string; supplier_name: string;
      item_id: string; item_name: string; item_kind: string; base_unit: string;
      received_quantity: string | null; conversion_factor: string; location_id: string | null; already_returned: string;
    }[];

    const returnable = lines
      // T-371 C4: exact (14,3) arithmetic on minted values, never `Number(...) - Number(...)` and a float `> 0`.
      .map((l) => ({ ...l, returnable: subtractQuantity(toBaseUnits(quantity(l.received_quantity ?? '0'), l.conversion_factor), quantity(l.already_returned)) }))
      .filter((l) => isPositiveQuantity(l.returnable));

    const supplierRows = await tx
      .select({ id: schema.suppliers.id, name: schema.suppliers.name })
      .from(schema.suppliers)
      .where(eq(schema.suppliers.orgId, actor.orgId))
      .orderBy(asc(schema.suppliers.name));

    // T-602 S6-3: one grouped query for every supplier's balance, not one per supplier.
    const creditBySupplier = new Map<string, string>();
    const balances = await supplierCreditBalances(tx, actor.orgId);
    for (const s of supplierRows) {
      const bal = balances.get(s.id) ?? ZERO;
      if (compare(bal, ZERO) === 1) creditBySupplier.set(s.id, bal);
    }

    const recentReturns = await tx
      .select({
        id: schema.supplierReturns.id,
        status: schema.supplierReturns.status,
        creditBasis: schema.supplierReturns.creditBasis,
        reason: schema.supplierReturns.reason,
        returnedOn: schema.supplierReturns.returnedOn,
        supplierId: schema.supplierReturns.supplierId,
      })
      .from(schema.supplierReturns)
      .where(eq(schema.supplierReturns.storeId, storeId))
      .orderBy(desc(schema.supplierReturns.createdAt))
      .limit(15);

    const locs = await tx
      .select({ id: schema.stockLocations.id, name: schema.stockLocations.name })
      .from(schema.stockLocations)
      .where(and(eq(schema.stockLocations.storeId, storeId), eq(schema.stockLocations.status, 'active')));

    const [money] = await tx
      .select({ id: schema.moneyAccounts.id })
      .from(schema.moneyAccounts)
      .where(
        and(
          eq(schema.moneyAccounts.storeId, storeId),
          eq(schema.moneyAccounts.instrument, 'cash'),
          // DEF-888: a retired account is refused by the domain, and a staff float cannot take a refund (its 1120 line needs a cash-request party).
          eq(schema.moneyAccounts.isActive, true),
          ne(schema.moneyAccounts.custodian, 'staff'),
        ),
      )
      .limit(1);

    return {
      hidden: (await waitingView(tx, actor, storeId)).hiddenDeliveries,
      returnableLines: returnable,
      suppliers: supplierRows,
      credits: creditBySupplier,
      recent: recentReturns,
      locations: locs,
      moneyAccountId: money?.id,
    };
  }),
    actionsAllowed(actor, ['inventory/returns/actions.ts:recordReturnAction', 'inventory/returns/actions.ts:refundCreditAction', 'inventory/returns/actions.ts:voidReturnAction'], storeId),
  ]);

  const supplierName = new Map(suppliers.map((s) => [s.id, s.name]));
  const locName = new Map(locations.map((l) => [l.id, l.name]));

  return (
    <Page density="table" className="space-y-4">
      <PageHeader
        wrapActions
        title="Supplier returns"
        description={<>
        The goods go back to the supplier and we hold a credit with them. The books pick the right account for you.
      </>}
      />
      <LinkRowBar>
        <Link data-screen-return href="/inventory" className={NAV_LINK}>
          Stock on hand
        </Link>
      </LinkRowBar>

      <FlashBanner flash={sp} />


      {credits.size > 0 && (
        <section className="rounded-[20px] border border-warning-ink bg-warning-soft p-4">
          <h2 className="text-sm font-medium">Spendable supplier credit</h2>
          <ul className="mt-2 text-sm">
            {[...credits.entries()].map(([supplierId, balance]) => (
              <li key={supplierId} className="flex items-center justify-between gap-2 py-1">
                <span>{supplierName.get(supplierId) ?? supplierId}: ₱{balance}</span>
                <ActionGate allowed={may['inventory/returns/actions.ts:refundCreditAction']}>
                  <CheckedForm rules={INVENTORY_REFUND_RULES} action={refundCreditAction} className="flex min-w-0 flex-1 items-center justify-end gap-2">
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="supplierId" value={supplierId} />
                    <input type="hidden" name="moneyAccountId" value={moneyAccountId ?? ''} />
                    <input type="hidden" name="requestId" value={requestId} />
                    <Field label={<span className="sr-only">Refund amount</span>} className="min-w-0 flex-1" rule={INVENTORY_REFUND_RULES.amount}>
                      <Input {...nativeAttrs(INVENTORY_REFUND_RULES.amount)} placeholder="refund amount" className="min-w-0 w-full" />
                    </Field>
                    <SubmitButton variant="secondary" disabled={!moneyAccountId}>
                      Refund
                    </SubmitButton>
                  </CheckedForm>
                </ActionGate>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-neutral-500">
            Apply it against a later AP payment instead by ticking &ldquo;use credit&rdquo; there —
            spending it is not a separate document.
          </p>
        </section>
      )}

      <h2 className="text-lg font-medium">Returnable lines</h2>
      <DataTable
        label="Returnable lines"
        rows={returnableLines}
        rowKey={(l) => l.delivery_line_id}
        emptyWords="Nothing received at this store has any quantity left to return."
        columns={[
          {
            key: 'item',
            header: 'Item',
            cell: (l) => (
              <>
                {l.item_name} <span className="text-xs text-muted">({l.base_unit})</span>
              </>
            ),
          },
          { key: 'supplier', header: 'Supplier', cell: (l) => <span className="text-muted">{l.supplier_name}</span> },
          { key: 'returnable', header: 'Returnable', numeric: true, cell: (l) => (hidden.has(l.delivery_id) ? 'Waiting' : l.returnable) },
          {
            key: 'record',
            header: 'Record',
            phoneBare: true,
            cell: (l) =>
              hidden.has(l.delivery_id) ? null : l.location_id ? (
                <ActionGate allowed={may['inventory/returns/actions.ts:recordReturnAction']}>
                <FormModal trigger="Return" triggerVariant="secondary" triggerIcon={null} triggerLabel={`Return ${l.item_name}`} title={`Return ${l.item_name} to ${l.supplier_name}`} size="sm">
                  <CheckedForm rules={INVENTORY_RETURN_RULES} action={recordReturnAction} className="space-y-4">
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="supplierId" value={l.supplier_id} />
                    <input type="hidden" name="deliveryId" value={l.delivery_id} />
                    <input type="hidden" name="deliveryLineId" value={l.delivery_line_id} />
                    <input type="hidden" name="itemId" value={l.item_id} />
                    <input type="hidden" name="itemKind" value={l.item_kind} />
                    <input type="hidden" name="locationId" value={l.location_id ?? ''} />
                    <FormGrid layout="fields">
                      <Field label="Quantity" width="name" rule={INVENTORY_RETURN_RULES.quantity}>
                        <Input {...nativeAttrs(INVENTORY_RETURN_RULES.quantity)} placeholder={`up to ${l.returnable}`} className="w-full tabular-nums" />
                      </Field>
                      <Field label="Reason" width="name" rule={INVENTORY_RETURN_RULES.reason}>
                        <Input {...nativeAttrs(INVENTORY_RETURN_RULES.reason)} placeholder="reason" className="w-full" />
                      </Field>
                    </FormGrid>
                    <DialogActions>
                      <SubmitButton variant="primary" icon={null}>
                        Return
                      </SubmitButton>
                    </DialogActions>
                  </CheckedForm>
                </FormModal>
                </ActionGate>
              ) : (
                <Button type="button" variant="secondary" icon={null} disabled>
                  Return
                </Button>
              ),
          },
        ]}
      />

      <h2 className="text-lg font-medium">Recent</h2>
      <DataTable
        label="Recent returns"
        rows={recent}
        rowKey={(r) => r.id}
        emptyWords="No returns recorded yet at this store."
        columns={[
          { key: 'date', header: 'Date', cell: (r) => formatBusinessDayLong(r.returnedOn) },
          { key: 'status', header: 'Status', phoneRight: true, cell: (r) => <Badge status={r.status} /> },
          { key: 'supplier', header: 'Supplier', cell: (r) => supplierName.get(r.supplierId) ?? r.supplierId },
          { key: 'basis', header: 'Basis', cell: (r) => <span className="text-muted">{BASIS_LABEL[r.creditBasis] ?? r.creditBasis}</span> },
          {
            key: 'action',
            header: 'Action',
            phoneBare: true,
            cell: (r) =>
              r.status === 'posted' ? (
                <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                  <RowActions
                    more={{
                      name: `return of ${formatBusinessDayLong(r.returnedOn)}`,
                      items: may['inventory/returns/actions.ts:voidReturnAction'] ? [
                        {
                          key: 'void',
                          node: (
                            <CheckedForm rules={INVENTORY_RETURN_VOID_RULES} action={voidReturnAction} className="flex flex-col gap-2">
                              <input type="hidden" name="returnId" value={r.id} />
                              <input type="hidden" name="store" value={storeId} />
                              <ConfirmDestructive
                                tier="admin-pin"
                                label="Void supplier return"
                                shortLabel="Void"
                                showLabel
                                reason={{ rule: INVENTORY_RETURN_VOID_RULES.reason, label: 'Void reason' }}
                                consequence="Gives the stock back and reverses the credit. An administrator must approve with their own PIN."
                              />
                            </CheckedForm>
                          ),
                        },
                      ] : [],
                    }}
                  />
                </div>
              ) : null,
          },
        ]}
      />
    </Page>
  );
}

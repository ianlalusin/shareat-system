'use client';
import { TRADE_ORDER_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';

/**
 * The "New trade order" form — DEF-138. One document for a wholesale sale and an internal
 * transfer alike (ADR-008 §8); the customer picked here decides which, and the form says so.
 *
 * ⭐ The rate is OPTIONAL on purpose. Left blank, `createTradeOrder` takes the customer's
 * price-list rate (a sale) or the branch price (a transfer) and CAPTURES it onto the line. The
 * placeholder shows that default so the person sees the agreed price before it is captured — and
 * sees "no default" before the server refuses the line.
 */
import { useState } from 'react';
import Link from 'next/link';
import { Button, DialogActions, FormGrid, FormSection, Input, Select , Field } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';
import { packChoiceLabels, piecesIn, unitWord } from '@shareat/domain/pack';
import type { AppliedPriceList, CustomerOption, ItemOption, PackQuote } from './lib';

interface LineDraft {
  key: number;
  itemId: string;
  quantity: string;
  rate: string;
  /** T-795: null = not chosen yet, so the buyer's price row decides. */
  sellBy: 'pack' | 'pcs' | null;
}

/** T-795: a choice made for another item or buyer does not carry over, and neither does a price typed per pack. */
const dropPack = (l: LineDraft): LineDraft => (l.sellBy === null ? l : { ...l, sellBy: null, rate: l.sellBy === 'pack' ? '' : l.rate });

const TREATMENT_HINT: Record<string, string> = {
  internal: 'One of our own stores: an internal transfer. No sale is recorded; stock moves at cost and the store price is the default rate.',
  external: 'An outside buyer: a real sale. Dispatching bills them and records the sale; the price list is the default rate.',
  inter_entity: 'Inter-entity sale to another company. Dispatching bills them and ships the stock; they confirm what they received on their side.',
};

export function NewOrderForm({
  // T-440: the prop is the page's `createOrderAction`; it keeps that name here so the form's server action is the one the guard traces.
  action: createOrderAction,
  storeId,
  storeName,
  customers,
  initialCustomerId,
  items,
  wholesaleItemIds,
  quotes,
  appliedLists,
  packQuotes,
  canEditPriceList = false,
  branchPrices,
  today,
  initial,
}: {
  action: (fd: FormData) => void | Promise<void>;
  /** T-771 S4: the top bar's store is the SELLING store; the form carries it hidden and has no store select. */
  storeId: string;
  storeName: string;
  customers: readonly CustomerOption[];
  /** T-713: a customer to start on (the profile's door); ignored unless it is one of `customers`. */
  initialCustomerId?: string;
  items: readonly ItemOption[];
  /** T-713: per selling store, the ids of the items it sells wholesale (the item flag with the store override). Absent = no filtering. */
  wholesaleItemIds?: Record<string, readonly string[]>;
  quotes: Record<string, Record<string, string>>;
  packQuotes?: Record<string, Record<string, PackQuote>>;
  /**
   * T-719: customerId -> the price list that prices them (own, else the default; null = none). Present = a SALE lists only items that have a price on it (`quotes`);
   * absent = no price filtering (the older callers and tests).
   */
  appliedLists?: Record<string, AppliedPriceList | null>;
  /** T-719: the viewer holds manage_chart_of_accounts, so the "item missing" footer links to the price list; otherwise it says to ask a manager. */
  canEditPriceList?: boolean;
  branchPrices: Record<string, string>;
  today: string;
  /** What was typed before a refused save, by field name; a line box repeats once per row. */
  initial?: Record<string, string | string[]>;
}) {
  const typedList = (name: string): string[] => [initial?.[name] ?? []].flat();
  const typedOne = (name: string): string | undefined => typedList(name)[0];
  const typedLines: LineDraft[] = typedList('itemId').map((itemId, i) => ({
    key: i + 1,
    itemId,
    quantity: typedList('quantity')[i] ?? '',
    rate: typedList('rate')[i] ?? '',
    sellBy: typedList('sellBy')[i] === 'pack' ? 'pack' : 'pcs',
  }));
  const [customerId, setCustomerId] = useState(customers.find((c) => c.id === (typedOne('customerId') ?? initialCustomerId))?.id ?? customers[0]?.id ?? '');
  const sellingStoreId = storeId;
  const [lines, setLines] = useState<LineDraft[]>(typedLines.length > 0 ? typedLines : [{ key: 1, itemId: items[0]?.id ?? '', quantity: '', rate: '', sellBy: null }]);
  const [nextKey, setNextKey] = useState(typedLines.length + 2);

  const customer = customers.find((c) => c.id === customerId);
  const treatment = customer?.treatment ?? 'external';
  const itemById = new Map(items.map((i) => [i.id, i]));
  // T-713 (Ian: "always show only items available for sold to customer tag on"): a SALE lists only what the selling store sells wholesale;
  // `createTradeOrder` refuses any other line, so the list and the server agree. An internal transfer keeps every item.
  const sellable = new Set(wholesaleItemIds?.[sellingStoreId] ?? []);
  const wholesaleItems = treatment === 'internal' || !wholesaleItemIds ? items : items.filter((i) => sellable.has(i.id));
  // T-719 (Ian: "dont show on any order screen dropdown the items that dont have price yet"): a SALE also needs a price on the customer's list; it follows the customer.
  const priceFiltered = treatment !== 'internal' && appliedLists !== undefined;
  const appliedList = appliedLists?.[customerId] ?? null;
  const visibleItems = priceFiltered ? wholesaleItems.filter((i) => quotes[customerId]?.[i.id] !== undefined) : wholesaleItems;
  const sellingStoreName = storeName;
  const effectiveItemId = (itemId: string) => (visibleItems.some((i) => i.id === itemId) ? itemId : (visibleItems[0]?.id ?? ''));

  function defaultRate(itemId: string): string | null {
    if (!itemId) return null;
    if (treatment === 'internal') return branchPrices[itemId] ?? null;
    return quotes[customerId]?.[itemId] ?? null;
  }

  function update(key: number, patch: Partial<LineDraft>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }
  function addLine() {
    setLines((prev) => [...prev, { key: nextKey, itemId: items[0]?.id ?? '', quantity: '', rate: '', sellBy: null }]);
    setNextKey((k) => k + 1);
  }
  function removeLine(key: number) {
    setLines((prev) => (prev.length === 1 ? prev : prev.filter((l) => l.key !== key)));
  }

  // T-719: the door for an item that is not listed. Native selects have no footer slot, so it sits right under the lines.
  const missingDoor = !priceFiltered ? null : canEditPriceList ? (
    <p className="text-xs">
      Item missing?{' '}
      <Link href={appliedList ? `/prices?tab=setups&setup=${appliedList.id}` : '/prices?tab=setups'} className={NAV_LINK}>
        Set up its price here
      </Link>
    </p>
  ) : (
    <p className="text-xs text-neutral-600 dark:text-neutral-400">Item missing? Ask a manager to set its price.</p>
  );

  const label = 'flex min-w-0 flex-col gap-2 text-xs text-neutral-600 dark:text-neutral-400';

  if (customers.length === 0 || items.length === 0) {
    return (
      <p className="mt-2 text-sm text-warning-ink">
        {customers.length === 0
          ? 'No active customers yet — record one under Customers in Trade first.'
          : 'No active items yet — add one under Items in Inventory first.'}
      </p>
    );
  }

  return (
    <CheckedForm rules={TRADE_ORDER_RULES} action={createOrderAction} className="mt-4 space-y-4">
      <FormSection title="Document">
        <FormGrid layout="fields">
          <input type="hidden" name="storeId" value={storeId} />
          <p className="text-sm">Selling store: <strong>{storeName}</strong></p>
          <Field label="Customer" rule={TRADE_ORDER_RULES.customerId} className={`${label} erp-field-long`}>
            <Select {...nativeAttrs(TRADE_ORDER_RULES.customerId)}


              value={customerId}
              onChange={(e) => {
                setCustomerId(e.target.value);
                setLines((prev) => prev.map(dropPack));
              }}
            >
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.treatment === 'internal' ? ' — our own store' : c.treatment === 'inter_entity' ? ' — another company' : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Order date" rule={TRADE_ORDER_RULES.orderDate} className={`${label} erp-field-date`}>
            <Input {...nativeAttrs(TRADE_ORDER_RULES.orderDate)}  type="date"  defaultValue={typedOne('orderDate') ?? today} />
          </Field>
          <Field label="Reference (optional)" className="erp-field-code">
            <Input name="referenceNo" placeholder="DR-0001" defaultValue={typedOne('referenceNo')} />
          </Field>
        </FormGrid>
      </FormSection>

      <p
        className={`text-xs ${treatment === 'internal'
            ? 'text-info'
            : 'text-neutral-600 dark:text-neutral-400'
          }`}
      >
        {treatment === 'inter_entity' && customer?.counterpartyOrgName
          ? `Inter-entity sale to ${customer.counterpartyOrgName}. Dispatch bills them and ships the stock; they confirm what they received on their side.`
          : TREATMENT_HINT[treatment]}
        {treatment === 'internal' && customer?.counterpartyStoreId === sellingStoreId && (
          <span className="ml-1 text-danger">⛔ That is the selling store itself — a store cannot transfer to itself.</span>
        )}
      </p>

      <FormSection title="Order lines" className="space-y-2">
        <div className="flex items-baseline justify-between">
          <h3 className="text-sm font-medium">Lines</h3>
          <Button type="button" variant="secondary" onClick={addLine}>
            + Add line
          </Button>
        </div>
        {wholesaleItems.length === 0 && (
          <p className="text-sm text-warning-ink">
            No item is sold wholesale at {sellingStoreName} yet. Switch it on on the item&rsquo;s page.
          </p>
        )}
        {wholesaleItems.length > 0 && visibleItems.length === 0 && (
          <p className="text-sm text-warning-ink">
            {appliedList
              ? `No item has a price on ${appliedList.name} yet.`
              : `No price list applies to ${customer?.name ?? 'this customer'} yet, so no item has a price.`}
          </p>
        )}
        {visibleItems.length > 0 && lines.map((l, idx) => {
          const itemId = effectiveItemId(l.itemId);
          const item = itemById.get(itemId);
          const pack = treatment === 'external' ? (item?.pack ?? null) : null;
          const packQuote = pack ? packQuotes?.[customerId]?.[itemId] : undefined;
          const sellBy = pack ? (l.sellBy ?? (packQuote?.perPack ? 'pack' : 'pcs')) : 'pcs';
          const byPack = pack !== null && sellBy === 'pack';
          const dflt = byPack ? (packQuote?.rate ?? null) : defaultRate(itemId);
          const pieces = byPack && /^\s*\d+\s*$/.test(l.quantity) ? piecesIn(l.quantity, pack.size) : null;
          const choice = pack && item ? packChoiceLabels(pack, item.baseUnit) : null;
          return (
            <div
              key={l.key}
              className={`grid grid-cols-2 gap-2 rounded-md border border-neutral-200 p-2 items-end dark:border-neutral-800 ${choice ? 'sm:grid-cols-[1fr_7rem_9rem_13rem_auto]' : 'sm:grid-cols-[1fr_7rem_9rem_auto]'}`}
            >
              <span className={`col-span-2 text-xs font-medium text-neutral-600 dark:text-neutral-400 ${choice ? 'sm:col-span-5' : 'sm:col-span-4'}`}>
                Line {idx + 1}
              </span>
              <label className={`${label} col-span-2 sm:col-span-1`}>
                Item
                <Select
                  name="itemId"
                  required
                  value={itemId}
                  onChange={(e) => update(l.key, { ...dropPack(l), itemId: e.target.value })}
                >
                  {visibleItems.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name} ({i.baseUnit})
                    </option>
                  ))}
                </Select>
              </label>
              <label className={label}>
                Quantity{item ? ` (${byPack ? unitWord(pack.unit, '2') : item.baseUnit})` : ''}
                <Input
                  name="quantity"
                  required
                  inputMode="decimal"
                  placeholder="0.000"
                  value={l.quantity}
                  onChange={(e) => update(l.key, { quantity: e.target.value })}
                  className="tabular-nums"
                />
              </label>
              {choice && (
                <label className={label}>
                  Sold by
                  <Select value={sellBy} onChange={(e) => update(l.key, { sellBy: e.target.value === 'pack' ? 'pack' : 'pcs', rate: '' })}>
                    <option value="pack">{choice.pack}</option>
                    <option value="pcs">{choice.piece}</option>
                  </Select>
                </label>
              )}
              <input type="hidden" name="sellBy" value={byPack ? 'pack' : ''} />
              <input type="hidden" name="packSizeShown" value={byPack ? pack.size : ''} />
              <label className={label}>
                {byPack ? `Price per ${pack.unit} ₱ (blank = default)` : 'Rate ₱ (blank = default)'}
                <Input
                  name="rate"
                  inputMode="decimal"
                  placeholder={dflt ? `₱${dflt}` : 'no default — state one'}
                  value={l.rate}
                  onChange={(e) => update(l.key, { rate: e.target.value, sellBy: pack ? sellBy : null })}
                  className={`tabular-nums ${dflt || l.rate ? '' : 'ring-1 ring-warning-ink'}`}
                />
              </label>
              <Button
                type="button"
                variant="danger"
                onClick={() => removeLine(l.key)}
                disabled={lines.length === 1}
                aria-label="Remove line"
              >
                Remove
              </Button>
              {byPack && pieces && (
                <p className="col-span-2 text-xs text-neutral-500 sm:col-span-5">
                  {l.quantity.trim()} {unitWord(pack.unit, l.quantity)} = {pieces} {item!.baseUnit}
                </p>
              )}
            </div>
          );
        })}
        {missingDoor}
        <p className="text-xs text-neutral-500 dark:text-neutral-500">
          The rate you use is <strong>saved</strong> on the line, so a later price-list change does not alter it. An amber rate box
          means nothing can price that line by default.
        </p>
      </FormSection>

      <FormSection title="Fees and notes">
        <FormGrid layout="fields">
          <Field label="Delivery fee ₱ (optional)" rule={TRADE_ORDER_RULES.deliveryFee} className={`${label} erp-field-code`}>
            <Input {...nativeAttrs(TRADE_ORDER_RULES.deliveryFee)} defaultValue={typedOne('deliveryFee')} placeholder="0.00" className="tabular-nums" />
          </Field>
          <Field label="Other fees ₱ (optional)" rule={TRADE_ORDER_RULES.otherFees} className={`${label} erp-field-code`}>
            <Input {...nativeAttrs(TRADE_ORDER_RULES.otherFees)} defaultValue={typedOne('otherFees')} placeholder="0.00" className="tabular-nums" />
          </Field>
          <label className={`${label} erp-field-long`}>
            Notes (optional)
            <Input name="notes" defaultValue={typedOne('notes')} />
          </label>
        </FormGrid>
      </FormSection>

      <DialogActions>
        <SubmitButton variant="primary">
          Save draft
        </SubmitButton>
      </DialogActions>
    </CheckedForm>
  );
}

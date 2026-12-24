'use client';

/**
 * T-785 — the Payment and Bill part of a goods form: New delivery (both doors) and a delivery's Add bill. The server
 * judges every figure again (`recordGoodsPurchase` / `addBillToDelivery`); this only shows the total and asks for what
 * that bill needs.
 */
import { add, compare, decimal, money, multiplyToMoney, ZERO, type Money } from '@shareat/core/money';
import { useState } from 'react';
import { MoneyLines, type MoneyLinesProps } from '@/components/money/MoneyLines';
import { Field, FieldGroup, FormGrid, FormSection, Input, Select } from '@/components/ui';

export interface BillSupplier {
  id: string;
  name: string;
  creditTermsDays: number | null;
}

export interface BillChoices {
  moneyLines: Pick<MoneyLinesProps, 'sources' | 'otherStoreSources' | 'storeNames' | 'staff'>;
  categories: readonly { id: string; label: string }[];
}

export type PaymentMode = 'now' | 'later' | 'none';

export interface GoodsAmount {
  quantity: string;
  unitCost: string;
}

/** Null until every filled line has a quantity and a price that read as figures. */
export function goodsTotalOf(lines: readonly GoodsAmount[]): Money | null {
  try {
    return add(ZERO, ...lines.map((l) => multiplyToMoney(decimal(l.quantity.trim(), '14,3'), decimal(l.unitCost.trim(), '14,4'))));
  } catch {
    return null;
  }
}

const feeOf = (raw: string): Money | null => {
  if (!raw.trim()) return ZERO;
  try {
    return money(raw.trim());
  } catch {
    return null;
  }
};

const peso = (v: string | number) => `₱${Number(v).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function BillFields({
  mode,
  onMode,
  allowNoBill = true,
  supplier,
  choices,
  goodsTotal,
  needsCategory,
  today,
}: {
  mode: PaymentMode;
  onMode: (mode: PaymentMode) => void;
  allowNoBill?: boolean;
  supplier: BillSupplier | undefined;
  choices: BillChoices;
  goodsTotal: Money | null;
  needsCategory: boolean;
  today: string;
}) {
  const [deliveryFee, setDeliveryFee] = useState('');
  const [otherFees, setOtherFees] = useState('');
  const fees = [feeOf(deliveryFee), feeOf(otherFees)];
  const feeTotal = fees[0] !== null && fees[1] !== null ? add(fees[0]!, fees[1]!) : null;
  const total = goodsTotal !== null && feeTotal !== null ? add(goodsTotal, feeTotal) : null;
  const categoryOptions = (
    <>
      <option value="">Choose…</option>
      {choices.categories.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
    </>
  );

  return (
    <>
      <FormSection title="Payment">
        <FormGrid>
          <Field size="M" label="Payment">
            <Select name="payment" value={mode} onChange={(e) => onMode(e.target.value as PaymentMode)}>
              <option value="now">Pay now</option>
              <option value="later">Pay later</option>
              {allowNoBill && <option value="none">No bill yet</option>}
            </Select>
          </Field>
        </FormGrid>
      </FormSection>

      {mode !== 'none' && (
        <FormSection title="Bill">
          <FormGrid>
            <Field size="S" label="Bill no." hint="Optional.">
              <Input name="invoiceNo" />
            </Field>
            <FieldGroup>
              <Field size="S" label="Bill date">
                <Input name="invoiceDate" type="date" required defaultValue={today} />
              </Field>
              <Field size="S" label="Due date" hint="Blank uses the supplier's terms.">
                <Input name="dueDate" type="date" />
              </Field>
            </FieldGroup>
            <FieldGroup>
              <Field size="S" label="Official receipt?">
                <Select name="isOfficialReceipt" defaultValue="">
                  <option value="">Supplier&apos;s usual</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </Select>
              </Field>
              <Field size="S" label="VAT type">
                <Select name="vatType" defaultValue="supplier_default">
                  <option value="supplier_default">Supplier&apos;s usual</option>
                  <option value="vatable">Vatable</option>
                  <option value="zero_rated">Zero-rated</option>
                  <option value="exempt">Exempt</option>
                  <option value="non_vat">Non-VAT</option>
                </Select>
              </Field>
            </FieldGroup>
            <Field size="S" label="VAT amount" hint="From the paper, if vatable.">
              <Input name="vatAmount" inputMode="decimal" />
            </Field>
            <FieldGroup>
              <Field size="S" label="Delivery fee" hint="Optional. Not an item.">
                <Input name="deliveryFee" inputMode="decimal" value={deliveryFee} onChange={(e) => setDeliveryFee(e.target.value)} />
              </Field>
              <Field size="S" label="Other fees" hint="Optional. Not an item.">
                <Input name="otherFees" inputMode="decimal" value={otherFees} onChange={(e) => setOtherFees(e.target.value)} />
              </Field>
            </FieldGroup>
            {feeTotal !== null && compare(feeTotal, ZERO) > 0 && (
              <Field size="M" label="Fees recorded under">
                <Select name="feesCategoryId" defaultValue="" required>
                  {categoryOptions}
                </Select>
              </Field>
            )}
            {needsCategory && (
              <Field size="M" label="Items with no category go under">
                <Select name="uncategorisedCategoryId" defaultValue="" required>
                  {categoryOptions}
                </Select>
              </Field>
            )}
          </FormGrid>
          <p className="text-sm font-medium" aria-live="polite">
            Bill total: <span className="font-mono tabular-nums">{total === null ? '—' : peso(total)}</span>
          </p>
          {mode === 'later' && supplier && supplier.creditTermsDays === null && (
            <p className="text-sm text-warning-ink">{supplier.name} is cash on delivery, so this can not be paid later.</p>
          )}
          {mode === 'now' && (
            <MoneyLines
              direction="out"
              {...choices.moneyLines}
              supplierId={supplier?.id ?? null}
              supplierName={supplier?.name ?? null}
              supplierCreditTermsDays={supplier?.creditTermsDays ?? null}
              mustTotal={total}
            />
          )}
        </FormSection>
      )}
    </>
  );
}

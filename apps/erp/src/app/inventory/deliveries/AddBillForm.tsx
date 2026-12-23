'use client';

/** T-785 — "Add bill" on a delivery with no bill yet: the received quantities are fixed, the person types the billed prices. */
import { useState } from 'react';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { BillFields, goodsTotalOf, type BillChoices, type BillSupplier, type PaymentMode } from '@/components/goods/BillFields';
import { DialogActions, Field, FormGrid, FormSection, Input, Select } from '@/components/ui';

export interface BillableRow {
  itemId: string;
  itemName: string;
  quantity: string;
  unit: string;
  unitPrice: string;
}

export function AddBillForm({
  action,
  deliveryId,
  supplierId: fixedSupplierId,
  suppliers,
  lines,
  billChoices,
  needsCategory,
  today,
}: {
  action: (fd: FormData) => void | Promise<void>;
  deliveryId: string;
  supplierId: string | null;
  suppliers: readonly BillSupplier[];
  lines: readonly BillableRow[];
  billChoices: BillChoices;
  needsCategory: boolean;
  today: string;
}) {
  const [mode, setMode] = useState<PaymentMode>('now');
  const [supplierId, setSupplierId] = useState(fixedSupplierId ?? '');
  const [prices, setPrices] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.itemId, l.unitPrice])));

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="deliveryId" value={deliveryId} />
      <FormSection title="Goods received">
        <FormGrid>
          {!fixedSupplierId && (
            <Field size="M" label="Supplier">
              <Select name="supplierId" required value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="" disabled>
                  Choose…
                </option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {lines.map((l) => (
            <Field key={l.itemId} size="M" label={`${l.itemName}: ${l.quantity} ${l.unit}`} hint={`Billed price per ${l.unit} ₱`}>
              <input type="hidden" name="priceItemId" value={l.itemId} />
              <Input
                name="price"
                required
                inputMode="decimal"
                className="tabular-nums"
                value={prices[l.itemId] ?? ''}
                onChange={(e) => setPrices((p) => ({ ...p, [l.itemId]: e.target.value }))}
              />
            </Field>
          ))}
        </FormGrid>
      </FormSection>
      <BillFields
        mode={mode}
        onMode={setMode}
        allowNoBill={false}
        supplier={suppliers.find((s) => s.id === supplierId)}
        choices={billChoices}
        goodsTotal={goodsTotalOf(lines.map((l) => ({ quantity: l.quantity, unitCost: prices[l.itemId] ?? '' })))}
        needsCategory={needsCategory}
        today={today}
      />
      <DialogActions>
        <SubmitButton variant="primary">Save</SubmitButton>
      </DialogActions>
    </form>
  );
}

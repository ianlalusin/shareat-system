'use client';
import { INVENTORY_DELIVERY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';

/**
 * The goods form — T-166 / DEF-135, T-785: one save for the delivery into Receiving, its bill and its payment. Used by
 * New delivery and by /expenses/new (Goods). One document for a supplier delivery or a cash
 * purchase; the kind picked here decides whether the supplier select is required (`purchase` must
 * still submit with none — a cash buy may genuinely have no registered vendor). Dynamic item rows,
 * same shape `NewOrderForm.tsx` (trade orders) and `NewUsageForm.tsx` (usage/wastage) already use
 * in this codebase.
 *
 * Shared progress upload posts a file id; without JavaScript the native picker still posts
 * the File. The action resolves either path and claims it onto the new delivery atomically.
 */
import { PhotoUpload } from '@/components/upload/PhotoUpload';
import { useId, useState } from 'react';
import Link from 'next/link';
import { NAV_LINK } from '@/components/action-link';
import { piecesIn, unitWord, type Pack } from '@shareat/domain/pack';
import { BillFields, goodsTotalOf, type BillChoices, type PaymentMode } from '@/components/goods/BillFields';
import { Button, Combobox, DialogActions, FormGrid, FormSection, Field, Input, Select } from '@/components/ui';

interface ItemOption {
  id: string;
  code: string;
  name: string;
  baseUnit: string;
  hasCategory: boolean;
  pack?: Pack | null;
}
interface SupplierOption {
  id: string;
  name: string;
  creditTermsDays: number | null;
}
interface LineDraft {
  key: number;
  itemId: string;
  orderedQuantity: string;
  purchaseUnit: string;
  conversionFactor: string;
  unitCost: string;
  unitTyped: boolean;
  factorTyped: boolean;
}

const emptyLine = (key: number): LineDraft => ({
  key,
  itemId: '',
  orderedQuantity: '',
  purchaseUnit: '',
  conversionFactor: '1',
  unitCost: '',
  unitTyped: false,
  factorTyped: false,
});
/** T-795: what picking `item` puts in Purchase unit and Conversion. A box the person typed in is never written over. */
export function unitsFor(l: LineDraft, item: ItemOption): Pick<LineDraft, 'purchaseUnit' | 'conversionFactor' | 'unitTyped'> {
  const unitTyped = l.unitTyped && l.purchaseUnit !== '';
  const purchaseUnit = unitTyped ? l.purchaseUnit : l.factorTyped ? item.baseUnit : (item.pack?.unit ?? item.baseUnit);
  const conversionFactor = l.factorTyped ? l.conversionFactor : item.pack && purchaseUnit === item.pack.unit ? item.pack.size : '1';
  return { purchaseUnit, conversionFactor, unitTyped };
}
const isBlank = (l: LineDraft) => !l.itemId && !l.orderedQuantity && !l.unitCost;

export function NewDeliveryForm({
  action: createDeliveryAction,
  storeId,
  tab = 'all',
  suppliers,
  items,
  usual = {},
  hasReceivingRoom,
  billChoices,
  requestId,
  from,
  preset,
  today,
}: {
  action: (fd: FormData) => void | Promise<void>;
  storeId: string;
  tab?: string;
  suppliers: readonly SupplierOption[];
  items: readonly ItemOption[];
  /** Supplier id -> its usual item ids, best first. */
  usual?: Readonly<Record<string, readonly string[]>>;
  hasReceivingRoom: boolean;
  billChoices: BillChoices;
  /** Minted once per page view, so a double tap is one purchase. */
  requestId: string;
  /** `expense` when opened from /expenses/new, so a refusal comes back there. */
  from?: 'expense';
  /** T-785: extra goods found at a count: the item filled in, and the count this entry closes. */
  preset?: { itemId: string; countId: string };
  today: string;
}) {
  const [mode, setMode] = useState<PaymentMode>('now');
  const [kind, setKind] = useState<'supplier' | 'purchase'>('supplier');
  const [supplierId, setSupplierId] = useState('');
  const [lines, setLines] = useState<LineDraft[]>(() => {
    const item = items.find((i) => i.id === preset?.itemId);
    return [item ? { ...emptyLine(1), itemId: item.id, ...unitsFor(emptyLine(1), item) } : emptyLine(1)];
  });
  const [nextKey, setNextKey] = useState(2);
  const idBase = useId();

  function update(key: number, patch: Partial<LineDraft>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }
  function addLine() {
    setLines((prev) => [...prev, emptyLine(nextKey)]);
    setNextKey((k) => k + 1);
  }
  function removeLine(key: number) {
    setLines((prev) => (prev.length === 1 ? prev : prev.filter((l) => l.key !== key)));
  }

  const FULL = 'mt-1 block w-full';
  const FLABEL = 'text-xs text-neutral-600 dark:text-neutral-400';
  const label = 'flex min-w-0 flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400';

  const option = (i: ItemOption) => ({ id: i.id, label: `${i.name} (${i.baseUnit})`, terms: [i.name, i.code] });
  const usualItems = (usual[supplierId] ?? []).flatMap((id) => items.find((i) => i.id === id) ?? []);
  const supplierName = suppliers.find((s) => s.id === supplierId)?.name;
  const itemGroups =
    usualItems.length > 0
      ? [
          { label: `Usual from ${supplierName}`, options: usualItems.map(option) },
          { label: 'All items', options: items.filter((i) => !usualItems.includes(i)).map(option) },
        ]
      : [{ options: items.map(option) }];
  const anyFilled = lines.some((l) => !isBlank(l));
  const filled = lines.filter((l) => !isBlank(l));
  const goodsTotal = filled.length ? goodsTotalOf(filled.map((l) => ({ quantity: l.orderedQuantity, unitCost: l.unitCost }))) : null;
  const needsCategory = filled.some((l) => items.find((i) => i.id === l.itemId)?.hasCategory === false);
  const billNeedsSupplier = kind === 'supplier' || mode !== 'none';

  if (!hasReceivingRoom) {
    return (
      <p className="mt-2 text-sm text-warning-ink">
        This store has no Receiving room.{' '}
        <Link href={`/inventory/locations?store=${storeId}`} className={NAV_LINK}>
          Add one under Rooms
        </Link>
        , then record the goods.
      </p>
    );
  }

  if (items.length === 0) {
    return (
      <p className="mt-2 text-sm text-warning-ink">
        No stocked items to buy yet — mark one purchasable under Items first. Anything else is an Other expense.
      </p>
    );
  }

  return (
    <CheckedForm rules={INVENTORY_DELIVERY_RULES} action={createDeliveryAction} onReset={() => { setSupplierId(''); setMode('now'); }} className="mt-4 space-y-4">
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="tab" value={tab} />
      <input type="hidden" name="requestId" value={requestId} />
      {from && <input type="hidden" name="from" value={from} />}
      {preset && <input type="hidden" name="putawayCountId" value={preset.countId} />}

      <FormSection title="Document">
        <FormGrid layout="fields">
          <Field rule={INVENTORY_DELIVERY_RULES.kind} width="code" label="Kind" className={FLABEL}>
            <Select {...nativeAttrs(INVENTORY_DELIVERY_RULES.kind)}


              value={kind}
              onChange={(e) => setKind(e.target.value === 'purchase' ? 'purchase' : 'supplier')}
              className={FULL}
            >
              <option value="supplier">Supplier delivery</option>
              <option value="purchase">Cash purchase</option>
            </Select>
          </Field>
          {billNeedsSupplier ? (
            <Field rule={INVENTORY_DELIVERY_RULES.supplierId} width="long" label="Supplier" className={FLABEL}>
              <Select {...nativeAttrs(INVENTORY_DELIVERY_RULES.supplierId)} required value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={FULL}>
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
          ) : (
            <Field rule={INVENTORY_DELIVERY_RULES.supplierId} width="long" label="Supplier (optional)" className={FLABEL}>
              <Select {...nativeAttrs(INVENTORY_DELIVERY_RULES.supplierId)} value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={FULL}>
                <option value="">— none, cash purchase —</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field width="code" label="Reference no. (DR/invoice)" className={FLABEL}>
            <Input name="referenceNo" placeholder="DR-0001" className={FULL} />
          </Field>
          <Field rule={INVENTORY_DELIVERY_RULES.deliveredOn} width="date" label="Delivered on" className={FLABEL}>
            <Input {...nativeAttrs(INVENTORY_DELIVERY_RULES.deliveredOn)}  type="date"  defaultValue={today} className={FULL} />
          </Field>
        </FormGrid>
      </FormSection>

      <FormSection title="Receipt evidence">
        <Field width="long" label="Photo of the paper" span="full" className={FLABEL}>
          {/* T-296: compressed to under 1 MB before submit; a PDF passes through untouched. */}
          <PhotoUpload
            name="proofPhoto"
            purpose="receipt_photo"
            storeId={storeId}
            label="Photo of the paper"
            required
          />
        </Field>
      </FormSection>
      <p className="text-xs text-neutral-500 dark:text-neutral-500">
        Required: the delivery receipt or invoice. A link or a typed reference is not enough.
      </p>

      <FormSection title="Goods (stocked items only)" className="erp-delivery-lines space-y-2">
        <div className="flex items-baseline justify-between">
          <h3 className="text-sm font-medium">Lines</h3>
          <Button type="button" variant="secondary" onClick={addLine} className="text-xs">
            + Add line
          </Button>
        </div>
        {lines.map((l, index) => {
          const required = anyFilled ? !isBlank(l) : index === 0;
          const picked = items.find((i) => i.id === l.itemId);
          const pack = picked?.pack && l.purchaseUnit === picked.pack.unit ? picked.pack : null;
          const pieces = pack ? piecesIn(l.orderedQuantity, l.conversionFactor) : null;
          return (
          <div
            key={l.key}
            className="erp-delivery-line grid grid-cols-2 gap-2 rounded-md border border-neutral-200 p-2 dark:border-neutral-800"
          >
            <div className={`${label} col-span-2`}>
              <label htmlFor={`${idBase}item${l.key}`}>Item</label>
              <Combobox
                id={`${idBase}item${l.key}`}
                name="itemId"
                required={required}
                placeholder="Type to find"
                groups={itemGroups}
                value={l.itemId}
                onChange={(itemId) => {
                  const item = items.find((i) => i.id === itemId);
                  update(l.key, { itemId, ...(item ? unitsFor(l, item) : {}) });
                }}
              />
            </div>
            <label className={label}>
              Quantity
              <Input
                name="orderedQuantity"
                required={required}
                inputMode="decimal"
                placeholder="0.000"
                value={l.orderedQuantity}
                onChange={(e) => update(l.key, { orderedQuantity: e.target.value })}
                className="tabular-nums"
              />
            </label>
            <label className={label}>
              Purchase unit
              <Input
                name="purchaseUnit"
                required={required}
                value={l.purchaseUnit}
                onChange={(e) => {
                  const purchaseUnit = e.target.value;
                  const fill = l.factorTyped || !picked?.pack ? {} : { conversionFactor: purchaseUnit === picked.pack.unit ? picked.pack.size : '1' };
                  update(l.key, { purchaseUnit, unitTyped: purchaseUnit !== '', ...fill });
                }}
              />
            </label>
            <label className={label}>
              Conversion (÷ base)
              <Input
                name="conversionFactor"
                required={required}
                inputMode="decimal"
                value={l.conversionFactor}
                onChange={(e) => update(l.key, { conversionFactor: e.target.value, factorTyped: e.target.value !== '' })}
                className="tabular-nums"
              />
            </label>
            <label className={label}>
              {l.purchaseUnit.trim() ? `Cost per ${l.purchaseUnit.trim()} ₱` : 'Unit cost ₱'}
              <Input
                name="unitCost"
                required={required}
                inputMode="decimal"
                placeholder="0.0000"
                value={l.unitCost}
                onChange={(e) => update(l.key, { unitCost: e.target.value })}
                className="tabular-nums"
              />
            </label>
            <Button
              type="button"
              variant="danger"
              onClick={() => removeLine(l.key)}
              disabled={lines.length === 1}
              aria-label="Remove line"
              className="text-xs"
            >
              Remove
            </Button>
            {pack && pieces && (
              <p className="col-span-full text-xs text-neutral-500">
                {l.orderedQuantity.trim()} {unitWord(pack.unit, l.orderedQuantity)} = {pieces} {picked!.baseUnit}
              </p>
            )}
          </div>
          );
        })}
      </FormSection>

      <BillFields
        mode={mode}
        onMode={setMode}
        supplier={suppliers.find((s) => s.id === supplierId)}
        choices={billChoices}
        goodsTotal={goodsTotal}
        needsCategory={needsCategory}
        today={today}
      />

      <DialogActions>
        <SubmitButton variant="primary">
          Save
        </SubmitButton>
      </DialogActions>
    </CheckedForm>
  );
}

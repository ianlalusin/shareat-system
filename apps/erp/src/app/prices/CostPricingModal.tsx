'use client';

import { useState, type ReactNode } from 'react';
import { MENU_COST_PRICING_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Button, DialogActions, Field, FormGrid, FormModal, Input, Select, SwitchField } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { saveCostPricingAction } from './cost-actions';

export interface CostPricingModalProps {
  storeId: string;
  variantId: string;
  label: string;
  isDefault: boolean;
  /** Main item only: the labels of the sizes that copy its price (`sizeFollowsMain`), so a new price updates them too. */
  followingSizes: readonly string[];
  lastDeliveryCost: string | null;
  initialManualCost: string | null;
  initialCostRuleMode: 'fixed_markup' | 'percent_markup' | null;
  initialCostRuleValue: string | null;
  initialActiveSource: 'cost_rule' | 'manual';
  initialLivePrice: string | null;
  initialInheritMainPrice: boolean;
  computedPrice: string | null;
  costRuleEnabled: boolean;
  trigger: ReactNode;
  triggerLabel: string;
  triggerClassName?: string;
}

const IS_ZERO_DECIMAL = /^0*(\.0*)?$/;

function isPositiveText(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('-')) return false;
  return !IS_ZERO_DECIMAL.test(trimmed);
}

/** A stored markup is numeric(14,4), so it reads back as '25.0000', which the amount rule refuses: show '25'. */
const plainMarkup = (v: string): string => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

/** The price box takes whole pesos ('199', not '199.00'). A price with centavos cannot be filled in, so the box stays blank (= leave it) and shows it as the placeholder. */
const wholePesos = (v: string | null): string => (v !== null && /^\d+(\.0+)?$/.test(v) ? v.replace(/\..*$/, '') : '');

export function CostPricingModal({ trigger, triggerLabel, triggerClassName, ...form }: CostPricingModalProps) {
  // The dialog stays mounted when closed, so the form restarts whenever what is saved changes; otherwise it would send back old figures.
  const saved = [form.initialLivePrice, form.initialInheritMainPrice, form.initialActiveSource, form.initialManualCost, form.initialCostRuleMode, form.initialCostRuleValue].join('|');
  return (
    <FormModal
      trigger={trigger}
      triggerIcon={null}
      triggerVariant="ghost"
      {...(triggerClassName ? { triggerClassName } : {})}
      triggerLabel={triggerLabel}
      title={`Cost & price setup — ${form.label}`}
      size="md"
    >
      <CostPricingForm key={saved} {...form} />
    </FormModal>
  );
}

function CostPricingForm({
  storeId,
  variantId,
  isDefault,
  followingSizes,
  lastDeliveryCost,
  initialManualCost,
  initialCostRuleMode,
  initialCostRuleValue,
  initialActiveSource,
  initialLivePrice,
  initialInheritMainPrice,
  computedPrice,
  costRuleEnabled,
}: Omit<CostPricingModalProps, 'trigger' | 'triggerLabel' | 'triggerClassName'>) {
  const [manualCost, setManualCost] = useState(initialManualCost ?? '');
  const [costRuleMode, setCostRuleMode] = useState<'fixed_markup' | 'percent_markup' | ''>(initialCostRuleMode ?? '');
  const [costRuleValue, setCostRuleValue] = useState(plainMarkup(initialCostRuleValue ?? ''));
  const [activeSource, setActiveSource] = useState<'cost_rule' | 'manual'>(initialActiveSource);
  const [manualPrice, setManualPrice] = useState(wholePesos(initialLivePrice));
  const [inheritMainPrice, setInheritMainPrice] = useState(initialInheritMainPrice);

  const hasPositiveManualCost = manualCost.trim() !== '' && isPositiveText(manualCost);
  const hasPositiveDeliveryCost = lastDeliveryCost !== null && isPositiveText(lastDeliveryCost);
  const ruleAllowed = manualCost.trim() !== '' ? hasPositiveManualCost : (costRuleEnabled || hasPositiveDeliveryCost);

  return (
    <CheckedForm rules={MENU_COST_PRICING_RULES} action={saveCostPricingAction} className="space-y-4">
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="variantId" value={variantId} />
      <input type="hidden" name="activeSource" value={activeSource} />
      <input type="hidden" name="filledPrice" value={wholePesos(initialLivePrice)} />

      <FormGrid>
        <Field
          label="Manual cost override (optional)"
          rule={MENU_COST_PRICING_RULES.manualCost}
          hint={
            lastDeliveryCost !== null
              ? `Leave blank to use latest delivery cost (₱${lastDeliveryCost}).`
              : 'No delivery cost yet. Enter a manual cost to enable cost-based pricing.'
          }
        >
          <Input
            {...nativeAttrs(MENU_COST_PRICING_RULES.manualCost)}
            placeholder={lastDeliveryCost ?? '0.00'}
            value={manualCost}
            onChange={(e) => setManualCost(e.target.value)}
            className="w-full"
          />
        </Field>

        <Field
          label="Cost-based markup rule"
          rule={MENU_COST_PRICING_RULES.costRuleValue}
          hint={ruleAllowed ? 'Always rounded UP to a whole peso.' : 'No cost yet — enter a manual cost or use manual price.'}
        >
          <div className="flex gap-2">
            <Select
              name="costRuleMode"
              value={costRuleMode}
              disabled={!ruleAllowed}
              onChange={(e) => {
                const val = e.target.value;
                setCostRuleMode(val === 'fixed_markup' || val === 'percent_markup' ? val : '');
              }}
              className="w-32"
            >
              <option value="">None</option>
              <option value="fixed_markup">+₱</option>
              <option value="percent_markup">+%</option>
            </Select>
            <Input
              {...nativeAttrs(MENU_COST_PRICING_RULES.costRuleValue)}
              placeholder={costRuleMode === 'percent_markup' ? '40' : '25.00'}
              disabled={!ruleAllowed}
              value={costRuleValue}
              onChange={(e) => setCostRuleValue(e.target.value)}
              className="w-full"
            />
          </div>
        </Field>

        <Field
          label="Manual selling price (₱)"
          rule={MENU_COST_PRICING_RULES.manualPrice}
          hint={
            activeSource === 'manual'
              ? 'Active source: manual price (always allowed, even without cost).'
              : `Active source: cost rule${computedPrice ? ` (₱${computedPrice})` : ''}. Editing this switches to manual.`
          }
        >
          <div className="flex items-center gap-2">
            <Input
              {...nativeAttrs(MENU_COST_PRICING_RULES.manualPrice)}
              placeholder={initialLivePrice ?? 'Whole pesos'}
              value={manualPrice}
              onChange={(e) => {
                setManualPrice(e.target.value);
                setActiveSource('manual');
              }}
              className="w-full"
            />
            {computedPrice !== null && ruleAllowed && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setActiveSource('cost_rule');
                  setManualPrice(wholePesos(computedPrice));
                }}
              >
                Use computed
              </Button>
            )}
          </div>
        </Field>

        {!isDefault && (
          <SwitchField
            name="inheritMainPrice"
            label="Copy main item price"
            defaultOn={inheritMainPrice}
            onChange={setInheritMainPrice}
          />
        )}
      </FormGrid>

      {isDefault && followingSizes.length > 0 && (
        <p className="text-sm text-muted">
          {`Updates ${followingSizes.length} ${followingSizes.length === 1 ? 'variation' : 'variations'}: ${followingSizes.join(', ')}`}
        </p>
      )}

      <DialogActions>
        <SubmitButton variant="primary">Save</SubmitButton>
      </DialogActions>
    </CheckedForm>
  );
}

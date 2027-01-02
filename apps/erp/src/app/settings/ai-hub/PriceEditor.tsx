'use client';
/** T-807: one model's price, with "Edit" opening a small form for the two prices. With no known price it says what the calls are counted at meanwhile. */
import { AI_PRICE_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, DialogActions, Field, FormGrid, FormModal, Input } from '@/components/ui';
import { savePriceAction } from './actions';

export interface PricedModel {
  provider: string;
  model: string;
  label: string;
  centsPerMillionIn: number;
  centsPerMillionOut: number;
  priceNeeded: boolean;
}

/** US cents per million tokens as dollars, by string surgery (no float). */
const dollars = (cents: number): string => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

function PriceForm({ m }: { m: PricedModel }) {
  return (
    <CheckedForm rules={AI_PRICE_RULES} action={savePriceAction} className="space-y-4 text-sm">
      <input type="hidden" name="provider" value={m.provider} />
      <input type="hidden" name="model" value={m.model} />
      <FormGrid>
        <Field label="Price going in (US$)" rule={AI_PRICE_RULES.priceIn}>
          <Input {...nativeAttrs(AI_PRICE_RULES.priceIn)} inputMode="decimal" defaultValue={m.priceNeeded ? '' : dollars(m.centsPerMillionIn)} className="w-full text-right" />
        </Field>
        <Field label="Price going out (US$)" rule={AI_PRICE_RULES.priceOut}>
          <Input {...nativeAttrs(AI_PRICE_RULES.priceOut)} inputMode="decimal" defaultValue={m.priceNeeded ? '' : dollars(m.centsPerMillionOut)} className="w-full text-right" />
        </Field>
      </FormGrid>
      <DialogActions>
        <SubmitButton variant="primary" pendingLabel="Saving…">
          Save
        </SubmitButton>
      </DialogActions>
    </CheckedForm>
  );
}

export function PriceLine({ m }: { m: PricedModel }) {
  const amounts = `$${dollars(m.centsPerMillionIn)} in, $${dollars(m.centsPerMillionOut)} out`;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      {m.priceNeeded && <Badge tone="warning" label="Price needed" />}
      <span className="text-muted">{m.priceNeeded ? `Counted at ${amounts} until you type it` : `${amounts} per million tokens`}</span>
    </div>
  );
}

/** Sits in the row with the model's other buttons. */
export function PriceEdit({ m }: { m: PricedModel }) {
  return (
    <FormModal trigger="Edit" triggerVariant="secondary" triggerLabel={`Edit the price of ${m.label}`} title={`Price of ${m.label}`} description="US dollars for one million tokens (small pieces of text), as the provider's price page gives it." size="sm">
      <PriceForm m={m} />
    </FormModal>
  );
}

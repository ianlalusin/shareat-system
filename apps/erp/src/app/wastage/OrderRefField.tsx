'use client';
/**
 * T-720 (Ian, 14 Dec 2026) - the order number box of the "Record a wastage" form. A Grab or Foodpanda wastage is paid back by the payout file only
 * per order, so for those channels the box is required (marked *); `recordOrderWastage` refuses it blank whatever this screen does.
 */
import { useFormValues } from '@/components/forms';
import { Field, Input } from '@/components/ui';

export function OrderRefField({ platformChannels }: { readonly platformChannels: readonly string[] }) {
  const values = useFormValues(['channel']);
  const required = platformChannels.includes(values?.channel ?? '');
  return (
    <Field
      label={
        <span className="text-neutral-600 dark:text-neutral-400">
          {required ? 'Order number' : 'Order number (optional)'}
          {required ? <span aria-hidden="true" className="ml-0.5 text-danger">*</span> : null}
        </span>
      }
      hint="Grab: the Short Order ID. Foodpanda: the Order Code."
    >
      {/* required only for a platform channel, which a static rule set cannot name: the domain refuses it blank whatever this box does */}
      <Input name="orderRef" {...(required ? { required: true } : {})} className="block w-full" />
    </Field>
  );
}

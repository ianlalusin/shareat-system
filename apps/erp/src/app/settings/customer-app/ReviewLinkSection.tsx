import { EditableRecord } from '@/components/forms';
import { Field, FormGrid, Input } from '@/components/ui';
import type { typedFor } from '@/lib/keep-typing';
import { setReviewLinkAction } from './actions';
import type { CustomerAppView } from './lib';

/**
 * T-731 ruling 4: the store's Google review link, offered to a diner who gives enough stars (the stars are the business rule `customer.google_review_min_stars`, in Business rules).
 * Blank means no link is offered. Also the way into the feedback report.
 */
export function ReviewLinkSection({ storeId, view, typed }: { storeId: string; view: CustomerAppView; typed: ReturnType<typeof typedFor> }) {
  return (
    <section data-review-link className="space-y-2 rounded-lg border border-surface-border p-4">
      <h2 className="font-medium">Feedback and Google review</h2>
      <p className="text-sm">{view.reviewLink ? 'Diners who give enough stars are offered the Google review link below.' : 'No Google review link is set, so no diner is offered one.'}</p>
      {view.canManage && (
        <EditableRecord action={setReviewLinkAction} label="Google review link" hidden={{ storeId }} typed={typed} quiet>
          <FormGrid>
            <Field size="L" label="Google review link" hint="Starts with https://. Leave blank for none.">
              <Input name="url" type="url" inputMode="url" defaultValue={view.reviewLink ?? ''} autoComplete="off" placeholder="https://" />
            </Field>
          </FormGrid>
        </EditableRecord>
      )}
      <div className="flex flex-wrap gap-x-4 text-sm">
        <a href="/settings/customer-app/feedback" className="inline-flex min-h-11 items-center underline">
          Diner feedback report
        </a>
        <a href="/settings/business-rules" className="inline-flex min-h-11 items-center underline">
          Business rules (stars for the link, stars that alert a manager)
        </a>
      </div>
    </section>
  );
}

import { LOYALTY_ADJUST_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { DialogActions, Field, FormGrid, FormModal, Input } from '@/components/ui';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { adjustPointsAction } from './actions';

/** Adjust points (T-734 S2). Owner only. Points to add (or a minus number to take off), then the reason, which the history shows. */
export function AdjustForm({ memberId }: { memberId: string }) {
  return (
    <FormModal trigger="Adjust points" title="Adjust points" size="md" triggerVariant="secondary" triggerIcon={null}>
      <CheckedForm rules={LOYALTY_ADJUST_RULES} action={adjustPointsAction} className="space-y-4 text-sm">
        <input type="hidden" name="memberId" value={memberId} />
        <FormGrid>
          <Field label="Points (minus to take off)" width="short" rule={LOYALTY_ADJUST_RULES.points}>
            <Input {...nativeAttrs(LOYALTY_ADJUST_RULES.points)} inputMode="numeric" />
          </Field>
          <Field label="Reason" width="name" rule={LOYALTY_ADJUST_RULES.reason}>
            <Input {...nativeAttrs(LOYALTY_ADJUST_RULES.reason)} autoComplete="off" placeholder="Points missed on a paid bill" />
          </Field>
        </FormGrid>
        <DialogActions>
          <SubmitButton variant="primary" icon={null}>
            Save
          </SubmitButton>
        </DialogActions>
      </CheckedForm>
    </FormModal>
  );
}

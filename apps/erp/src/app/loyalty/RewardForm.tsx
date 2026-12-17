import { LOYALTY_REWARD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import type { RewardView } from '@shareat/domain';
import { CheckedForm } from '@/components/forms';
import { Checkbox, DialogActions, Field, FormGrid, FormModal, Input, Select } from '@/components/ui';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { saveRewardAction } from './actions';

/**
 * The reward window (T-734 S2). Busiest first: name, what it takes off, the points it costs, then the limits and the stores. Adding and editing are the same form; a reward
 * can be switched off without deleting it, so the points history still reads. "Only at" lists the stores that offer it (none ticked = every store); "Not at" always wins.
 */
export function RewardForm({ reward, stores }: { reward?: RewardView; stores: readonly { id: string; name: string }[] }) {
  const edit = reward !== undefined;
  return (
    <FormModal trigger={edit ? 'Edit' : '+ Add reward'} title={edit ? `Edit ${reward.name}` : 'Add reward'} size="md" triggerVariant={edit ? 'secondary' : 'primary'}>
      <CheckedForm rules={LOYALTY_REWARD_RULES} action={saveRewardAction} className="space-y-4 text-sm">
        {edit ? <input type="hidden" name="reward" value={reward.id} /> : null}
        <FormGrid>
          <Field label="Name (up to 80 letters)" width="name" rule={LOYALTY_REWARD_RULES.name}>
            <Input {...nativeAttrs(LOYALTY_REWARD_RULES.name)} defaultValue={reward?.name ?? ''} autoComplete="off" placeholder="₱50 off your bill" />
          </Field>
          <Field label="Takes off" width="short">
            <Select name="kind" defaultValue={reward?.kind ?? 'fixed'}>
              <option value="fixed">Pesos off</option>
              <option value="percent">Percent off</option>
            </Select>
          </Field>
          <Field label="Amount (pesos, or percent)" width="short" rule={LOYALTY_REWARD_RULES.value}>
            <Input {...nativeAttrs(LOYALTY_REWARD_RULES.value)} defaultValue={reward?.value.replace(/\.00$/, '') ?? ''} inputMode="decimal" />
          </Field>
          <Field label="Points needed" width="short" rule={LOYALTY_REWARD_RULES.pointsCost}>
            <Input {...nativeAttrs(LOYALTY_REWARD_RULES.pointsCost)} defaultValue={reward ? String(reward.pointsCost) : ''} />
          </Field>
          <Field label="Most per visit" width="short" rule={LOYALTY_REWARD_RULES.maxPerVisit}>
            <Input {...nativeAttrs(LOYALTY_REWARD_RULES.maxPerVisit)} defaultValue={String(reward?.maxPerVisit ?? 1)} />
          </Field>
          <Field label="Most claims per store" width="short" rule={LOYALTY_REWARD_RULES.maxClaimsPerStore} hint="Empty means no limit.">
            <Input {...nativeAttrs(LOYALTY_REWARD_RULES.maxClaimsPerStore)} defaultValue={reward?.maxClaimsPerStore == null ? '' : String(reward.maxClaimsPerStore)} />
          </Field>
          <Field label="Note for staff (optional)" width="name" rule={LOYALTY_REWARD_RULES.description}>
            <Input {...nativeAttrs(LOYALTY_REWARD_RULES.description)} defaultValue={reward?.description ?? ''} autoComplete="off" />
          </Field>
          <Field label="Status" width="short">
            <Select name="active" defaultValue={reward && !reward.active ? 'off' : 'on'}>
              <option value="on">On</option>
              <option value="off">Off</option>
            </Select>
          </Field>
        </FormGrid>
        <fieldset className="space-y-2">
          <legend className="text-xs text-muted">Only at these stores (none ticked means every store).</legend>
          <div className="flex flex-wrap gap-4">
            {stores.map((s) => (
              <Checkbox key={s.id} name="onlyAt" value={s.id} label={s.name} defaultChecked={reward?.onlyAtStoreIds.includes(s.id) ?? false} />
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-xs text-muted">Not at these stores (always wins).</legend>
          <div className="flex flex-wrap gap-4">
            {stores.map((s) => (
              <Checkbox key={s.id} name="optOut" value={s.id} label={s.name} defaultChecked={reward?.optedOutStoreIds.includes(s.id) ?? false} />
            ))}
          </div>
        </fieldset>
        <DialogActions>
          <SubmitButton variant="primary" icon={null}>
            Save
          </SubmitButton>
        </DialogActions>
      </CheckedForm>
    </FormModal>
  );
}

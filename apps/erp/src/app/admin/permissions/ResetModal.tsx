'use client';

/**
 * T-695 - the "Reset to job defaults" batch window, shared by the person table and the job table's "Apply to everyone". One checkbox per permission that would change (all ticked),
 * "Select all" / "Select none", one reason, one primary button that says how many it will reset. The server action (`applyPermissionReset`) re-checks every row; ticking here decides nothing.
 * Row `key` is "personId|kind|id" and travels as the repeated `item` field.
 */
import { useState } from 'react';
import { ADMIN_BLOCK_CAPABILITY_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { applyToEveryoneAction } from '../access-defaults/actions';
import { resetPersonPermissionsAction } from '../users/actions';
import { Button, Checkbox, DialogActions, Field, FormGrid, FormModal, Input } from '@/components/ui';

export interface ResetRow {
  readonly key: string;
  readonly personName?: string;
  readonly label: string;
  readonly where: string;
  readonly now: 'On' | 'Off';
  readonly after: 'On' | 'Off';
}

export const RESET_EMPTY = {
  person: 'Nothing to reset — this person has only what their jobs give.',
  job: 'Nothing to reset — everyone in this job has exactly the job’s permissions.',
} as const;

export function ResetModal({
  rows,
  hidden,
  mode,
}: {
  rows: readonly ResetRow[];
  hidden: Readonly<Record<string, string>>;
  mode: 'person' | 'job';
}) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(rows.map((r) => r.key)));
  const [reason, setReason] = useState('');
  const n = rows.filter((r) => ticked.has(r.key)).length;
  const flip = (key: string, on: boolean) => setTicked((s) => { const next = new Set(s); if (on) next.add(key); else next.delete(key); return next; });
  return (
    <FormModal
      trigger={mode === 'person' ? 'Reset to job defaults' : 'Apply to everyone in this job'}
      triggerIcon={null}
      triggerVariant="secondary"
      title={mode === 'person' ? 'Reset to job defaults' : 'Apply the job’s permissions to everyone'}
      description={mode === 'person' ? 'Each ticked line goes back to what the job gives.' : 'Each ticked line puts one person back to what the job gives. Untick a person to keep their change.'}
      size="lg"
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{RESET_EMPTY[mode]}</p>
      ) : (
        // Two literal forms, one per screen: the live-check guard (T-440) reads each action by name, so a prop-passed action would not be seen.
        mode === 'person' ? (
          <CheckedForm rules={ADMIN_BLOCK_CAPABILITY_RULES} action={resetPersonPermissionsAction} className="space-y-4 text-sm">
                {Object.entries(hidden).map(([k, v]) => (
                  <input key={k} type="hidden" name={k} value={v} />
                ))}
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="secondary" icon={null} onClick={() => setTicked(new Set(rows.map((r) => r.key)))}>
                    Select all
                  </Button>
                  <Button type="button" variant="secondary" icon={null} onClick={() => setTicked(new Set())}>
                    Select none
                  </Button>
                </div>
                <ul className="relative max-h-72 divide-y divide-surface-border overflow-auto rounded-[14px] border border-surface-border">
                  {rows.map((r) => (
                    <li key={r.key} className="px-2">
                      <Checkbox
                        name="item"
                        value={r.key}
                        checked={ticked.has(r.key)}
                        onChange={(e) => flip(r.key, e.target.checked)}
                        label={
                          <span>
                            {r.personName ? <span className="font-medium">{r.personName} — </span> : null}
                            {r.label} — {r.where} — Now {r.now} — After {r.after}
                          </span>
                        }
                      />
                    </li>
                  ))}
                </ul>
                <FormGrid>
                  <Field size="L" label="Reason" hint="At least 8 characters. It goes in the activity log." rule={ADMIN_BLOCK_CAPABILITY_RULES.reason}>
                    <Input {...nativeAttrs(ADMIN_BLOCK_CAPABILITY_RULES.reason)} value={reason} onChange={(e) => setReason(e.target.value)} className="w-full" />
                  </Field>
                </FormGrid>
                <DialogActions>
                  <SubmitButton variant="primary" icon={null} disabled={n === 0 || reason.trim().length < 8}>
                    {`Reset ${n} permission${n === 1 ? '' : 's'}`}
                  </SubmitButton>
                </DialogActions>
          </CheckedForm>
        ) : (
          <CheckedForm rules={ADMIN_BLOCK_CAPABILITY_RULES} action={applyToEveryoneAction} className="space-y-4 text-sm">
                {Object.entries(hidden).map(([k, v]) => (
                  <input key={k} type="hidden" name={k} value={v} />
                ))}
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="secondary" icon={null} onClick={() => setTicked(new Set(rows.map((r) => r.key)))}>
                    Select all
                  </Button>
                  <Button type="button" variant="secondary" icon={null} onClick={() => setTicked(new Set())}>
                    Select none
                  </Button>
                </div>
                <ul className="relative max-h-72 divide-y divide-surface-border overflow-auto rounded-[14px] border border-surface-border">
                  {rows.map((r) => (
                    <li key={r.key} className="px-2">
                      <Checkbox
                        name="item"
                        value={r.key}
                        checked={ticked.has(r.key)}
                        onChange={(e) => flip(r.key, e.target.checked)}
                        label={
                          <span>
                            {r.personName ? <span className="font-medium">{r.personName} — </span> : null}
                            {r.label} — {r.where} — Now {r.now} — After {r.after}
                          </span>
                        }
                      />
                    </li>
                  ))}
                </ul>
                <FormGrid>
                  <Field size="L" label="Reason" hint="At least 8 characters. It goes in the activity log." rule={ADMIN_BLOCK_CAPABILITY_RULES.reason}>
                    <Input {...nativeAttrs(ADMIN_BLOCK_CAPABILITY_RULES.reason)} value={reason} onChange={(e) => setReason(e.target.value)} className="w-full" />
                  </Field>
                </FormGrid>
                <DialogActions>
                  <SubmitButton variant="primary" icon={null} disabled={n === 0 || reason.trim().length < 8}>
                    {`Reset ${n} permission${n === 1 ? '' : 's'}`}
                  </SubmitButton>
                </DialogActions>
          </CheckedForm>
        )
      )}
    </FormModal>
  );
}

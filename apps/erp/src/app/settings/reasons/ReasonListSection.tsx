import { SETTINGS_REASON_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { REASON_LIST_TITLES, REASON_OTHER, REASON_TYPED_KINDS, SEATING_COUNTS_MAX, type ReasonKindKey } from '@shareat/domain/pos/rules-leaf';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { Badge, Field, FormGrid, Input, SwitchField, Table, Td, Th, EmptyNote, SignalTip } from '@/components/ui';
import type { typedFor } from '@/lib/keep-typing';
import { createReasonAction, updateReasonAction } from './actions';
import type { ReasonOptionView } from './lib';

/**
 * T-741 S3: ONE list of reasons (Reason / Order / Status / Edit). A table on a desktop, stacked cards on a phone (`Table card`). One Edit per reason holds the words, the order and the
 * on/off switch. The "Add reason" form sits under the table. "Other" is not stored: the POS appends it to the four typed lists.
 */
export function ReasonListSection({
  kind,
  rows,
  canManage,
  typedOf,
}: {
  kind: ReasonKindKey;
  rows: ReasonOptionView[];
  canManage: boolean;
  /** T-389: per reason, what was typed before a refused Edit (from `typedFor` in the page), so the record reopens with it. */
  typedOf: Readonly<Record<string, ReturnType<typeof typedFor>>>;
}) {
  const title = REASON_LIST_TITLES[kind];
  const active = rows.filter((r) => r.active).length;
  const typed = (REASON_TYPED_KINDS as readonly string[]).includes(kind);
  return (
    <section data-reason-list={kind} className="space-y-4 rounded-lg border border-surface-border p-4">
      <h2 className="font-medium">
        {title} <span className="text-sm font-normal text-muted">({active} on)</span>
      </h2>
      <p className="text-xs text-muted">
        {kind === 'seating_count'
          ? `What the kitchen brings to a new table, at most ${SEATING_COUNTS_MAX} on. Each starts at the number of guests.`
          : typed
            ? `The POS adds "${REASON_OTHER}" after these, and the cashier types the words.`
            : 'The cashier picks one of these. Nothing is typed by hand.'}
      </p>
      {rows.length === 0 ? (
        <EmptyNote>No reasons yet.</EmptyNote>
      ) : (
        <Table label={title} card={{ title: 'Reason', subtitle: 'Status', keys: ['Order'] }}>
          <thead>
            <tr>
              <Th>Reason</Th>
              <Th numeric>Order</Th>
              <Th>Status</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-reason-option>
                <Td className="font-medium">{r.label}</Td>
                <Td className="text-right tabular-nums">{r.sortOrder}</Td>
                <Td>
                  <Badge tone={r.active ? 'success' : 'closed'} label={r.active ? 'On' : 'Off'} />
                </Td>
                <Td className="text-right whitespace-nowrap">
                  {canManage && (
                    <div data-card-ignore className="flex items-center justify-end">
                      <EditableRecord quiet action={updateReasonAction} label={r.label} hidden={{ reasonId: r.id }} typed={typedOf[r.id] ?? null} rules={SETTINGS_REASON_RULES}>
                        <FormGrid>
                          <Field label="Reason" width="name" rule={SETTINGS_REASON_RULES.label}>
                            <Input {...nativeAttrs(SETTINGS_REASON_RULES.label)} defaultValue={r.label} autoComplete="off" />
                          </Field>
                          <Field label="Order" width="short" rule={SETTINGS_REASON_RULES.sortOrder}>
                            <Input {...nativeAttrs(SETTINGS_REASON_RULES.sortOrder)} defaultValue={String(r.sortOrder)} autoComplete="off" />
                          </Field>
                        </FormGrid>
                        <SwitchField name="active" defaultOn={r.active} label="Offered on the POS" />
                        <SignalTip kind="help" label="Switching a reason off">A reason is switched off, never deleted. Past records keep the words they were saved with.</SignalTip>
                      </EditableRecord>
                    </div>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {canManage && (
        <CheckedForm rules={SETTINGS_REASON_RULES} action={createReasonAction} className="space-y-2 text-sm">
          <input type="hidden" name="kind" value={kind} />
          <FormGrid>
            <Field label="New reason" width="name" rule={SETTINGS_REASON_RULES.label}>
              <Input {...nativeAttrs(SETTINGS_REASON_RULES.label)} autoComplete="off" />
            </Field>
            <Field label="Order" width="short" rule={SETTINGS_REASON_RULES.sortOrder}>
              <Input {...nativeAttrs(SETTINGS_REASON_RULES.sortOrder)} defaultValue={String(Math.min(rows.reduce((m, r) => Math.max(m, r.sortOrder), 0) + 10, 999))} autoComplete="off" />
            </Field>
          </FormGrid>
          <SubmitButton variant="primary">Save</SubmitButton>
        </CheckedForm>
      )}
    </section>
  );
}

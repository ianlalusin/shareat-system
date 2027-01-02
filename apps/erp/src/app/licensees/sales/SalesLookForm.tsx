'use client';

/** T-693 - the licensee sales look form. Pressing the button is the only thing that reads (and records) anything. */
import { useState, useTransition, type ReactNode } from 'react';
import { Button, Field, FormGrid, Input, Select } from '@/components/ui';
import { CheckedForm } from '@/components/forms/CheckedForm';
import { LICENSEE_SALES_LOOK_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { viewLicenseeSalesAction as viewOnServer } from './actions';

export interface LicenseeChoice {
  id: string;
  name: string;
}

export function LicenseeSalesLookForm({ choices, selected, from, to }: { choices: LicenseeChoice[]; selected: string; from: string; to: string }) {
  const [result, setResult] = useState<ReactNode | null>(null);
  const [pending, start] = useTransition();
  // A forwarder to the server action of the same name: it only keeps the answer on screen.
  const viewLicenseeSalesAction = (fd: FormData) => {
    start(async () => {
      setResult(await viewOnServer(null, fd));
    });
  };
  return (
    <div className="space-y-4">
      <CheckedForm rules={LICENSEE_SALES_LOOK_RULES} action={viewLicenseeSalesAction} className="space-y-4">
        <FormGrid>
          <Field label="Licensee">
            <Select name="licenseeOrgId" defaultValue={selected}>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="From" rule={LICENSEE_SALES_LOOK_RULES.from}>
            <Input {...nativeAttrs(LICENSEE_SALES_LOOK_RULES.from)} type="date" defaultValue={from} />
          </Field>
          <Field label="To" rule={LICENSEE_SALES_LOOK_RULES.to}>
            <Input {...nativeAttrs(LICENSEE_SALES_LOOK_RULES.to)} type="date" defaultValue={to} />
          </Field>
        </FormGrid>
        <p className="text-sm text-muted">You see their sales only: not their staff, costs or stock. Each press is kept in your activity log.</p>
        <Button icon={null} type="submit" disabled={pending}>
          View sales
        </Button>
      </CheckedForm>
      {result}
    </div>
  );
}

'use client';

/** T-693 - the licensee sales look form. Pressing the button is the only thing that reads (and records) anything. */
import { useState, useTransition, type FormEvent, type ReactNode } from 'react';
import { Button, Field, FormGrid, Input, Select, SignalTip } from '@/components/ui';
import { viewLicenseeSalesAction } from './actions';

export interface LicenseeChoice {
  id: string;
  name: string;
}

export function LicenseeSalesLookForm({ choices, selected, from, to }: { choices: LicenseeChoice[]; selected: string; from: string; to: string }) {
  const [result, setResult] = useState<ReactNode | null>(null);
  const [pending, start] = useTransition();
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    start(async () => {
      setResult(await viewLicenseeSalesAction(null, fd));
    });
  };
  return (
    <div className="space-y-4">
      <form method="post" onSubmit={onSubmit} className="space-y-4">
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
          <Field label="From (YYYY-MM-DD)">
            <Input name="from" type="text" defaultValue={from} placeholder="2026-12-01" />
          </Field>
          <Field label="To (YYYY-MM-DD)">
            <Input name="to" type="text" defaultValue={to} placeholder="2026-12-07" />
          </Field>
        </FormGrid>
        <SignalTip kind="warning" label="What you can see">You see their sales only: not their staff, costs or stock. Each press is kept in your activity log.</SignalTip>
        <Button icon={null} type="submit" disabled={pending}>
          View sales
        </Button>
      </form>
      {result}
    </div>
  );
}

'use client';

/** T-398 S6d - the two look forms. Pressing the button is the only thing that reads (and logs) anything. */
import { useState, useTransition, type FormEvent, type ReactNode } from 'react';
import { Button, Field, FormGrid, Input, Select, Textarea } from '@/components/ui';
import { CheckedForm } from '@/components/forms/CheckedForm';
import { FRANCHISE_SALES_LOOK_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { viewFranchiseSalesAction as viewOnServer, viewFranchiseStockAction } from './actions';

type LookAction = (prev: ReactNode | null, fd: FormData) => Promise<ReactNode>;

/** A press runs the server action once and keeps what it returns. (useState + a transition: the same one-press, one-call, with no auto-resubmit.) */
function useLook(action: LookAction): [ReactNode | null, (e: FormEvent<HTMLFormElement>) => void, boolean] {
  const [result, setResult] = useState<ReactNode | null>(null);
  const [pending, start] = useTransition();
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    start(async () => {
      setResult(await action(null, fd));
    });
  };
  return [result, onSubmit, pending];
}

export interface FranchiseeChoice {
  id: string;
  name: string;
}

function Notice({ name }: { name: string }) {
  return <p className="text-sm text-muted">{name} will see that you looked: your name, the time and the reason you type are kept in their access log.</p>;
}

function FranchiseePick({ choices, selected }: { choices: FranchiseeChoice[]; selected: string }) {
  return (
    <Field label="Franchise">
      <Select name="franchiseeOrgId" defaultValue={selected}>
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function SalesLookForm({ choices, selected, from, to }: { choices: FranchiseeChoice[]; selected: string; from: string; to: string }) {
  const [result, setResult] = useState<ReactNode | null>(null);
  const [pending, start] = useTransition();
  const name = choices.find((c) => c.id === selected)?.name ?? 'The franchise';
  // A forwarder to the server action of the same name: it only keeps the answer on screen.
  const viewFranchiseSalesAction = (fd: FormData) => {
    start(async () => {
      setResult(await viewOnServer(null, fd));
    });
  };
  return (
    <div className="space-y-4">
      <CheckedForm rules={FRANCHISE_SALES_LOOK_RULES} action={viewFranchiseSalesAction} className="space-y-4">
        <FormGrid>
          <FranchiseePick choices={choices} selected={selected} />
          <Field label="From" rule={FRANCHISE_SALES_LOOK_RULES.from}>
            <Input {...nativeAttrs(FRANCHISE_SALES_LOOK_RULES.from)} type="date" defaultValue={from} />
          </Field>
          <Field label="To" rule={FRANCHISE_SALES_LOOK_RULES.to}>
            <Input {...nativeAttrs(FRANCHISE_SALES_LOOK_RULES.to)} type="date" defaultValue={to} />
          </Field>
          <Field label="Reason (optional)" span="full">
            <Textarea name="reason" rows={2} />
          </Field>
        </FormGrid>
        <Notice name={name} />
        <Button icon={null} type="submit" disabled={pending}>
          View sales
        </Button>
      </CheckedForm>
      {result}
    </div>
  );
}

export function StockLookForm({ choices, selected }: { choices: FranchiseeChoice[]; selected: string }) {
  const [result, onSubmit, pending] = useLook(viewFranchiseStockAction);
  const name = choices.find((c) => c.id === selected)?.name ?? 'The franchise';
  return (
    <div className="space-y-4">
      <form method="post" onSubmit={onSubmit} className="space-y-4">
        <FormGrid>
          <FranchiseePick choices={choices} selected={selected} />
          <Field label="Reason (optional)" span="full">
            <Textarea name="reason" rows={2} />
          </Field>
        </FormGrid>
        <Notice name={name} />
        <Button icon={null} type="submit" disabled={pending}>
          View stock
        </Button>
      </form>
      {result}
    </div>
  );
}

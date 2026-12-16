'use client';

/**
 * T-694 - the partner setup form. Two presses: "Show the plan" (writes nothing) and "Confirm and set up", which stays off until a plan has been shown for exactly what is typed:
 * changing any box turns it off again. The server runs the same function either way; this only orders the presses.
 */
import { useState, useTransition, type FormEvent } from 'react';
import { Banner, Button, Field, FormGrid, Input, Select, Textarea } from '@/components/ui';
import { setUpPartnerAction, type SetupOutcome } from './actions';

const HEADINGS: Record<NonNullable<SetupOutcome['status']>, string> = {
  'dry-run': 'The plan. Nothing has been written yet.',
  created: 'Done. The company is set up.',
  resumed: 'Done. The missing parts were added.',
  'already-set-up': 'Nothing to do. This company is already set up.',
};

export function SetupForm({ nextMonthStart }: { nextMonthStart: string }) {
  const [kind, setKind] = useState<'franchise' | 'licensee'>('licensee');
  const [outcome, setOutcome] = useState<SetupOutcome | null>(null);
  const [planned, setPlanned] = useState(false);
  const [pending, start] = useTransition();

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const fd = new FormData(e.currentTarget);
    fd.set('intent', submitter?.value === 'confirm' ? 'confirm' : 'plan');
    start(async () => {
      const result = await setUpPartnerAction(fd);
      setOutcome(result);
      if (result.intent === 'plan') setPlanned(result.ok && result.status !== 'already-set-up');
      else setPlanned(false);
    });
  };

  return (
    <div className="space-y-4">
      <form method="post" onSubmit={onSubmit} onChange={() => setPlanned(false)} className="space-y-4">
        <FormGrid>
          <Field label="What kind of company" hint="A franchise buys from our commissary and we can see its stock. A licensee uses our system, stands on its own and pays us a percentage of its gross sales.">
            <Select name="kind" value={kind} onChange={(e) => setKind(e.target.value === 'franchise' ? 'franchise' : 'licensee')}>
              <option value="licensee">Licensee</option>
              <option value="franchise">Franchise</option>
            </Select>
          </Field>
          <Field label="Company name" size="M">
            <Input name="orgName" />
          </Field>
          <Field label="Company code" hint="Short and permanent, for example SDV. It can never be changed.">
            <Input name="orgCode" />
          </Field>
          <Field label="First store name" size="M">
            <Input name="storeName" />
          </Field>
          <Field label="Store code">
            <Input name="storeCode" />
          </Field>
          <Field label="Store address" size="L">
            <Input name="storeAddress" />
          </Field>
          <Field label="Owner last name">
            <Input name="ownerLast" />
          </Field>
          <Field label="Owner first name">
            <Input name="ownerFirst" />
          </Field>
          <Field label="Owner email" size="M" hint={kind === 'licensee' ? 'The owner becomes the company’s first admin.' : 'The owner becomes a manager, with no employment record.'}>
            <Input name="ownerEmail" />
          </Field>
          <Field label="Staff, one per line" size="L" hint="Last name, First name, Position. Positions: Cashier, Kitchen Staff, Server, Dishwasher, Slicer, Inventory Staff. Leave empty to add staff later.">
            <Textarea name="staff" rows={4} placeholder="Santos, Maria, Cashier" />
          </Field>
          <Field label="We may see their sales from" hint="The first day, as YYYY-MM-DD.">
            <Input name="salesVisibleFrom" type="text" placeholder="2027-01-01" />
          </Field>

          {kind === 'licensee' ? (
            <>
              <Field label="Billed to (customer on our books)" size="M" hint="Left empty, it is the company name.">
                <Input name="customerName" />
              </Field>
              <Field label="Percentage of gross" hint="For example 3 or 3.25. No VAT.">
                <Input name="ratePercent" placeholder="3" />
              </Field>
              <Field label="Percentage starts" hint="The first of a month, as YYYY-MM-DD.">
                <Input name="rateFrom" type="text" defaultValue={nextMonthStart} />
              </Field>
              <Field label="Billing day" hint="The day of the month the fee falls due, from 1 to 28.">
                <Select name="billingDay" defaultValue="5">
                  {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          ) : (
            <>
              <Field label="Our person: last name" hint="Our own person inside the new company, an admin there.">
                <Input name="ourLast" />
              </Field>
              <Field label="Our person: first name">
                <Input name="ourFirst" />
              </Field>
              <Field label="Our person: email" size="M" hint="Must not already belong to anyone else.">
                <Input name="ourEmail" />
              </Field>
              <Field label="Customer name on our books" size="M" hint="Left empty, it is the company name.">
                <Input name="customerName" />
              </Field>
              <Field label="Supplier name on their books" size="M">
                <Input name="supplierName" />
              </Field>
              <Field label="Price list name" size="M">
                <Input name="priceListName" />
              </Field>
              <Field label="Credit limit (optional)">
                <Input name="creditLimit" />
              </Field>
              <Field label="Days to pay (optional)">
                <Input name="creditTermsDays" />
              </Field>
            </>
          )}
        </FormGrid>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" name="intent" value="plan" variant="secondary" icon={null} disabled={pending}>
            Show plan
          </Button>
          <Button title="Confirm and set up" aria-label="Confirm and set up" type="submit" name="intent" value="confirm" variant="primary" disabled={pending || !planned}>
            Confirm
          </Button>
        </div>
        {!planned && <p className="text-sm text-muted">Show the plan first. Nothing is written until you confirm it.</p>}
      </form>

      {outcome && !outcome.ok && <Banner tone="error">{outcome.error}</Banner>}
      {outcome && outcome.ok && outcome.status && (
        <section className="space-y-2 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800" aria-label="Setup plan and result" data-setup-result={outcome.status}>
          <h2 className="text-sm font-medium">{HEADINGS[outcome.status]}</h2>
          <ul className="space-y-2 text-sm">
            {outcome.steps?.map((s) => (
              <li key={s.key}>
                <strong>{s.state === 'done' ? 'Already there' : s.state === 'added' ? 'Added' : 'Will be added'}:</strong> {s.label}
              </li>
            ))}
          </ul>
          {outcome.status === 'created' || outcome.status === 'resumed' ? (
            <p className="text-sm text-muted">
              Next: load the master data and register the clock terminal for this company (separate steps), then the point-of-sale link on the day it starts.
            </p>
          ) : null}
        </section>
      )}
    </div>
  );
}

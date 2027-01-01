import { storePageScope } from '../../lib/store-scope';
import { listActingPersons } from '../expenses/lib';
import {
  chargeShortageAction,
  closeShiftAction,
  openShiftAction,
  recordCountAction,
} from './actions';
import {
  chargeableShortages,
  nextMomentFor,
  peso,
  tillOverview,
  today,
  varianceOf,
  varianceSentence,
  type ShiftView,
  type TillCountRow,
} from './lib';
import { CheckedForm, FieldCheck } from '@/components/forms';
import { TILL_OPEN_SHIFT_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { PageTitle } from '@/components/shell/PageTitle';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { withFlash } from '@/lib/flash';
import { FlashBanner, FormGrid, Input, Select, statusLabel, EmptyState, Table, Th, Td, NumTd } from '@/components/ui';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { SubmitButton } from '@/components/feedback/SubmitButton';

export const metadata = { title: 'Till custody — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
  store?: string;
}

export default async function TillPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const scope = await storePageScope('/till', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;

  if (!storeId) {
    return (
      <Page density="table" className="space-y-4">
        <h1 className="text-2xl font-semibold">Till custody</h1>
        <PageDescription>
          No store is set up yet.
        </PageDescription>
      </Page>
    );
  }

  const [{ open, recent, accounts, chargedLineIds }, people, may] = await Promise.all([
    tillOverview(actor.orgId, storeId),
    listActingPersons(actor.orgId, storeId),
    actionsAllowed(
      actor,
      [
        'till/actions.ts:openShiftAction',
        'till/actions.ts:recordCountAction',
        'till/actions.ts:closeShiftAction',
        'till/actions.ts:chargeShortageAction',
      ],
      storeId,
    ),
  ]);

  // The shift a new one would take over from: the most recent CLOSED shift that nobody has
  // already inherited. A branching chain is refused by the database; this stops it being offered.
  const inherited = new Set(recent.map((v) => v.shift.prevShiftId).filter(Boolean));
  const handoverFrom = recent.find(
    (v) => v.shift.status === 'closed' && !inherited.has(v.shift.id),
  );

  return (
    <Page density="table">
      <div>
        <PageTitle note={<>
          Who is holding the till, and what they counted. A count here is real cash counted by hand, so a
          shortage is charged to a named person.
        </>}>
          Till custody
        </PageTitle>
      </div>

      <FlashBanner flash={sp} />

      {/* ---------------------------------------------------------------- the open shift */}
      {open ? (
        <OpenShift
          view={open}
          storeId={storeId}
          accounts={accounts}
          canRecordCount={may['till/actions.ts:recordCountAction']}
          canCloseShift={may['till/actions.ts:closeShiftAction']}
        />
      ) : (
        <section className="space-y-4 rounded-lg border border-dashed border-neutral-300 p-4 dark:border-neutral-700">
          <h2 className="text-sm font-medium">Nobody is holding this till</h2>
          <p className="max-w-2xl text-xs text-neutral-500">
            A store can have only one open shift at a time. Two open shifts would mean two people think they hold the same cash.
          </p>
          <ActionGate allowed={may['till/actions.ts:openShiftAction']}>
            <CheckedForm rules={TILL_OPEN_SHIFT_RULES} action={openShiftAction} className="space-y-4">
              <input type="hidden" name="storeId" value={storeId} />
              <FormGrid>
              <Field label="Trading date" rule={TILL_OPEN_SHIFT_RULES.businessDate}>
                <Input {...nativeAttrs(TILL_OPEN_SHIFT_RULES.businessDate)} type="date" defaultValue={today()} className="w-full" />
              </Field>
              {handoverFrom && (
                <label className="flex flex-col gap-1">
                  <span className={LABEL}>Taking over from</span>
                  <Select name="prevShiftId" defaultValue="" className="w-full">
                    <option value="">Nobody — first shift of the day</option>
                    <option value={handoverFrom.shift.id}>
                      Shift {handoverFrom.shift.shiftNo}, {formatBusinessDayLong(handoverFrom.shift.businessDate)} (
                      {handoverFrom.shift.closedByName ?? 'unknown'})
                    </option>
                  </Select>
                </label>
              )}
              </FormGrid>
              <SubmitButton pendingLabel="Saving…">Open shift</SubmitButton>
            </CheckedForm>
          </ActionGate>
        </section>
      )}

      {/* ---------------------------------------------------------------- history */}
      <section className="space-y-4">
        <h2 className="text-sm font-medium">Recent shifts</h2>
        {recent.length === 0 ? (
          <EmptyState size="sm" illustration="register" title="No shift has been closed at this store yet." />
        ) : (
          recent.map((v) => (
            <ClosedShift
              key={v.shift.id}
              view={v}
              storeId={storeId}
              people={people}
              chargedLineIds={chargedLineIds}
              canChargeShortage={may['till/actions.ts:chargeShortageAction']}
            />
          ))
        )}
      </section>
    </Page>
  );
}

/* -------------------------------------------------------------------------------------- */

function OpenShift({
  view,
  storeId,
  accounts,
  canRecordCount,
  canCloseShift,
}: {
  view: ShiftView;
  storeId: string;
  accounts: { id: string; name: string; glAccountCode: string; floatTarget: string | null }[];
  canRecordCount: boolean;
  canCloseShift: boolean;
}) {
  const { shift, counts } = view;
  const closeCounts = counts.filter((c) => c.moment === 'close');
  // `null` once every pocket counted in has been counted out — the form then disappears
  // rather than offering a duplicate the database would refuse.
  const nextMoment = nextMomentFor(counts, accounts);

  return (
    <section className="space-y-4 rounded-lg border border-success p-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-sm font-medium">
          Shift {shift.shiftNo} — {formatBusinessDayLong(shift.businessDate)}
        </h2>
        <span className="rounded bg-success-soft px-2 py-0.5 text-xs text-success">
          Open
        </span>
        <span className="text-xs text-neutral-500">
          held by {shift.openedByName ?? 'unknown'}
          {shift.prevShiftId && ' · taken over by handover'}
        </span>
      </div>

      {counts.length > 0 && <CountTable counts={counts} />}

      <ActionGate allowed={Boolean(nextMoment) && canRecordCount}>
      {nextMoment && (
      <form action={recordCountAction} className="space-y-4">
        <input type="hidden" name="storeId" value={storeId} />
        <input type="hidden" name="shiftId" value={shift.id} />
        <input type="hidden" name="moment" value={nextMoment} />
        <p className="text-xs font-medium">
          {nextMoment === 'open' ? 'Opening count' : 'Closing count'}
          <span className="ml-2 font-normal text-neutral-500">
            Leave a pocket blank if you did not count it. Blank is not zero.
          </span>
        </p>
        <FormGrid>
          {accounts.map((a) => (
            <label key={a.id} className="flex flex-col gap-1">
              <span className={LABEL}>
                {a.name}
                {a.floatTarget && (
                  <span className="ml-1 text-neutral-500 dark:text-neutral-400">float {peso(Number(a.floatTarget))}</span>
                )}
              </span>
              <input
                name={`count:${a.id}`}
                inputMode="decimal"
                placeholder="0.00"
                className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink"
              />
            </label>
          ))}
        </FormGrid>
        <SubmitButton pendingLabel="Saving…" title={nextMoment === 'open' ? 'Record opening count' : 'Record closing count'} aria-label={nextMoment === 'open' ? 'Record opening count' : 'Record closing count'}>
          {nextMoment === 'open' ? 'Record opening' : 'Record closing'}
        </SubmitButton>
      </form>
      )}
      </ActionGate>

      <ActionGate allowed={closeCounts.length > 0 && canCloseShift}>
        <form action={closeShiftAction} className="flex flex-wrap items-end gap-4 border-t border-neutral-200 pt-4 dark:border-neutral-800">
          <input type="hidden" name="storeId" value={storeId} />
          <input type="hidden" name="shiftId" value={shift.id} />
          <Input name="notes" placeholder="Handover notes (optional)" className="w-full min-w-0 flex-1 basis-64" />
          <SubmitButton variant="secondary">Close shift</SubmitButton>
        </form>
      </ActionGate>
    </section>
  );
}

function ClosedShift({
  view,
  storeId,
  people,
  chargedLineIds,
  canChargeShortage,
}: {
  view: ShiftView;
  storeId: string;
  people: { id: string; displayName: string }[];
  chargedLineIds: ReadonlySet<string>;
  canChargeShortage: boolean;
}) {
  const { shift, counts } = view;
  // Already-charged shortages are NOT offered again — the debt is on the books against a
  // named person, and a form saying otherwise is worse than no form.
  const shortages = chargeableShortages(counts, chargedLineIds);
  const settled = counts.filter((c) => c.moment === 'close' && chargedLineIds.has(c.id));

  return (
    <div className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-sm font-medium">
          Shift {shift.shiftNo} — {formatBusinessDayLong(shift.businessDate)}
        </span>
        <span className="rounded bg-closed-soft px-2 py-0.5 text-xs text-closed">
          {statusLabel(shift.status)}
        </span>
        <span className="text-xs text-neutral-500">
          {shift.openedByName ?? 'unknown'}, closed by {shift.closedByName ?? 'unknown'}
        </span>
      </div>

      {counts.length > 0 && <CountTable counts={counts} />}

      {settled.map((c) => (
        <p
          key={c.id}
          className="rounded border border-neutral-200 p-4 text-xs text-neutral-500 dark:border-neutral-800"
        >
          {peso(Math.abs(varianceOf(c)))} charged to a named person as an advance to that employee. Topping up the till from the office is a separate transfer.
        </p>
      ))}

      <ActionGate allowed={canChargeShortage}>
      {shortages.map((c) => (
        <form
          key={c.id}
          action={chargeShortageAction}
          className="flex flex-wrap items-end gap-2 rounded border border-danger p-4"
        >
          <input type="hidden" name="storeId" value={storeId} />
          <input type="hidden" name="countLineId" value={c.id} />
          <div className="w-full text-xs text-danger">
            {/* The wording is the guard: a COUNTED short is chargeable, a LEDGER short is not. */}
            {varianceSentence(varianceOf(c), peso)}
          </div>
          <FormGrid className="w-full">
          <label className="flex flex-col gap-1">
            <span className={LABEL}>Charge to</span>
            <Select name="personId" defaultValue="" className="w-full">
              <option value="">Choose a person…</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                </option>
              ))}
            </Select>
          </label>
          <Input name="note" placeholder="Note (optional)" className="w-full" />
          </FormGrid>
          <SubmitButton variant="secondary" icon={null} title="Charge to this person" aria-label="Charge to this person">Charge</SubmitButton>
        </form>
      ))}
      </ActionGate>
    </div>
  );
}

function CountTable({ counts }: { counts: TillCountRow[] }) {
  return (
    <Table className="min-w-[34rem]">
      <thead>
        <tr>
          <Th>Moment</Th>
          <Th>Pocket</Th>
          <Th numeric>Counted</Th>
          <Th numeric>Expected</Th>
          <Th>Variance</Th>
        </tr>
      </thead>
      <tbody>
        {counts.map((c) => {
          const v = varianceOf(c);
          return (
            <tr key={c.id}>
              <Td className="text-xs text-neutral-500">{c.moment === 'open' ? 'Opening' : 'Closing'}</Td>
              <Td>
                {c.moneyAccountName}
              </Td>
              <NumTd className="font-mono">
                {peso(Number(c.counted))}
              </NumTd>
              <NumTd className="font-mono text-neutral-500">
                {peso(Number(c.expected))}
              </NumTd>
              <Td className={`text-xs ${
                    v === 0
                      ? 'text-neutral-500'
                      : v < 0
                        ? 'text-danger'
                        : 'text-warning-ink'
                  }`}>
                {varianceSentence(v, peso)}
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

const LABEL = 'text-xs font-medium text-neutral-600 dark:text-neutral-400';

function Field({ label, rule, children }: { label: string; rule: FieldRule; children: React.ReactNode }) {
  // T-440: the label keeps its look; the live helper line sits OUTSIDE it (never part of the accessible name).
  return (
    <div>
      <label className="flex flex-col gap-1">
        <span className={LABEL}>{label}</span>
        {children}
      </label>
      <FieldCheck rule={rule} />
    </div>
  );
}

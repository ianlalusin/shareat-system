import Link from 'next/link';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { LIABILITY_ADD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { add, compare, money, ZERO } from '@shareat/core/money';
import { LIABILITY_CATEGORIES } from '@shareat/db/schema';
import { storeListScope } from '@/lib/store-scope';
import { createLiabilityAction } from './actions';
import { CATEGORY_LABEL, listRegister, listStores, peso, today } from './lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { ActionGate } from '@/components/ActionGate';
import { actionsAllowed } from '@/lib/action-access';
import { withFlash } from '@/lib/flash';
import { NAV_LINK } from '@/components/action-link';
import { Banner, Field, FlashBanner, FormGrid, FormModal, FormSection, Input, LinkRow, RowLink, Select, DialogActions, EmptyNote, Table, Th, Td, NumTd } from '@/components/ui';

export const metadata = { title: 'Liabilities — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
}

export default async function LiabilitiesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  // T-764: the top bar's choice (one store, or "All stores") decides which stores' rows show; the route gate and the viewer's stores are inside `storeListScope`.
  const scope = await storeListScope('/liabilities', sp.store);
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeIds, storeId } = scope;

  const [stores, rows, may] = await Promise.all([
    listStores(actor.orgId),
    listRegister(actor.orgId, storeIds),
    actionsAllowed(actor, ['liabilities/actions.ts:createLiabilityAction'], storeId),
  ]);
  const storeById = new Map(stores.map((s) => [s.id, s]));

  // ⭐ Overdue first. v1 has no due date at all, so it can show what is owed and never what is late
  // — the question people open this screen to ask.
  const overdue = rows.filter((r) => r.overdue);
  const owed = add(ZERO, ...rows.map((r) => money(r.position.outstanding)));

  return (
    <Page density="table">
      <PageHeader
        title="Liabilities"
        description={
          <>
            What the business owes that is not tracked anywhere else. Supplier invoices, loans, wages
            and statutory contributions each have their own page.
          </>
        }
        actions={
          <>
            <Link href="/liabilities/unpaid" className={NAV_LINK}>
              Everything unpaid
            </Link>
        {/* T-448: the add form is a modal opened from the header. */}
        <ActionGate allowed={!storeId || may['liabilities/actions.ts:createLiabilityAction']}>
        <FormModal
          trigger="+ Record obligation"
          title="Record an obligation"
          description="This records what it is. Nothing is owed until it is charged, the same separation as a loan that has not been drawn."
          size="md"
        >
          <CheckedForm rules={LIABILITY_ADD_RULES} action={createLiabilityAction} className="space-y-4">
            <FormSection title="Obligation">
              <FormGrid layout="fields">
                {storeId ? (
                  <input type="hidden" name="storeId" value={storeId} />
                ) : (
                  <p className="text-sm text-muted">Pick one store in the top bar to add.</p>
                )}
                <Field label="What it is" width="name" rule={LIABILITY_ADD_RULES.name}>
                  <Input {...nativeAttrs(LIABILITY_ADD_RULES.name)} placeholder="Accrued rent — January" className="w-full" />
                </Field>
                <Field label="Category" width="code">
                  <Select name="category" defaultValue="other" className="w-full">
                    {LIABILITY_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {CATEGORY_LABEL[c] ?? c}
                      </option>
                    ))}
                  </Select>
                </Field>
              </FormGrid>
            </FormSection>
            <FormSection title="Due date and details">
              <FormGrid layout="fields">
                <Field
                  label="Due"
                  width="date"
                  rule={LIABILITY_ADD_RULES.dueOn}
                  hint="Optional — but an obligation with no due date can never be reported late."
                >
                  <Input {...nativeAttrs(LIABILITY_ADD_RULES.dueOn)} type="date" defaultValue={today()} className="w-full" />
                </Field>
                <Field label="Description" width="name" hint="Optional.">
                  <Input name="description" className="w-full" />
                </Field>
                <Field label="Notes" width="name" hint="Optional.">
                  <Input name="notes" className="w-full" />
                </Field>
              </FormGrid>
            </FormSection>
            <DialogActions>
              <SubmitButton variant="primary" disabled={!storeId} title={storeId ? undefined : 'Pick one store in the top bar to add.'}>
                Record obligation
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
        </FormModal>
        </ActionGate>
          </>
        }
      />

      <FlashBanner flash={sp} />

      {overdue.length > 0 && (
        <Banner tone="warning">
          <h2 className="font-medium">
            {overdue.length === 1 ? 'One obligation is' : `${overdue.length} obligations are`} past
            due
          </h2>
          <ul className="space-y-1">
            {overdue.map((r) => (
              <li key={r.id}>
                <Link href={`/liabilities/${r.id}`} className="text-sm underline underline-offset-2">
                  {r.name}
                </Link>{' '}
                — <span className="font-mono tabular-nums">{peso(r.position.outstanding)}</span>, due{' '}
                {r.dueOn ? formatBusinessDayLong(r.dueOn) : '—'}
              </li>
            ))}
          </ul>
        </Banner>
      )}

      {rows.length > 0 && (
        <div className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <span className="text-neutral-600 dark:text-neutral-400">Still owed, across all</span>{' '}
          <span className="font-mono font-medium tabular-nums">{peso(owed)}</span>
        </div>
      )}

      {rows.length > 0 ? (
        <Table className="min-w-[820px]">
          <thead>
            <tr>
              <Th>Obligation</Th>
              <Th>Store</Th>
              <Th>Due</Th>
              <Th numeric>Charged</Th>
              <Th numeric>Paid</Th>
              <Th numeric>Outstanding</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <LinkRow key={r.id} className={compare(money(r.position.outstanding), ZERO) > 0 ? '' : 'opacity-60'}>
                <Td>
                  <RowLink href={`/liabilities/${r.id}`}>
                    {r.name}
                  </RowLink>
                  <div className="text-xs text-neutral-500 dark:text-neutral-400">
                    {CATEGORY_LABEL[r.category] ?? r.category}
                  </div>
                </Td>
                <Td>{storeById.get(r.storeId)?.code ?? '—'}</Td>
                <Td className={`text-xs whitespace-nowrap ${
                      r.overdue ? 'text-warning-ink' : ''
                    }`}>
                  {r.dueOn ? formatBusinessDayLong(r.dueOn) : '—'}
                  {r.overdue && ' · overdue'}
                </Td>
                <NumTd className="font-mono">
                  {peso(r.position.charged)}
                </NumTd>
                <NumTd className="font-mono">
                  {peso(r.position.paid)}
                </NumTd>
                <NumTd className="font-mono">
                  {peso(r.position.outstanding)}
                </NumTd>
              </LinkRow>
            ))}
          </tbody>
        </Table>
      ) : (
        <EmptyNote>No obligations recorded.</EmptyNote>
      )}
    </Page>
  );
}

import {
  ATTENDANCE_LEAVE_RECORD_RULES,
  ATTENDANCE_LEAVE_REQUEST_RULES,
  ATTENDANCE_LEAVE_VOID_RULES,
  nativeAttrs,
} from '@shareat/domain/field-rules';
import { serverFailureSentence } from '@/lib/server-failure';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import type { ReactNode } from 'react';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { heldStoresIncludingClosed } from '@/lib/held-stores';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '../../../lib/page-access';
import { limitedAudienceForAdmin } from '../../../lib/staff-page-visibility';
import {
  groupByRequest,
  holdsManageAttendance,
  labelFor,
  loadBalanceOf,
  loadMine,
  loadProofFileId,
  loadRequestDetail,
  loadRoster,
  loadStoreLeave,
  withOrgPrincipal,
  type RequestGroup,
} from './lib';
import {
  approveLeaveAction,
  attachLeaveDocumentAction,
  cancelLeaveAction,
  recordLeaveAction,
  rejectLeaveAction,
  requestLeaveAction,
  voidLeaveAction,
} from './actions';
import { Page } from '@/components/shell/Page';
import { PhotoUpload } from '@/components/upload/PhotoUpload';
import { CertificateView } from './CertificateView';
import { KeepSiblingForms } from '@/components/forms/KeepSiblingForms';
import { Badge, Banner, Button, Field, FlashBanner, FormGrid, Input, Select, Textarea, FormSection, FormModal, DialogActions, LinkRow, RowAction, RowLink, Table, Td, Th, EmptyState } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { LEAVE_DECISION, LEAVE_VOID } from './typed-forms';
import { ACTION_LINK, NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Leave — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  from?: string;
  to?: string;
  request?: string;
  ok?: string;
  error?: string;
}


/*
  ⭐ **Leave: ask for a day off, and decide on it.** T-436.

  Everyone sees the top half (their own balance, a request form, their own requests). A manager (anyone holding
  `manage_attendance`) also sees the half below it: what is waiting for a decision, what is approved, and a form to record an absence
  after the fact. Every rule - the monthly and yearly limits, the 5 paid Service Incentive Leave days, "you cannot approve your own
  leave" - is enforced in the domain, not on this page: the page only shows why something was refused.

  ⛔ A medical note and a certificate photo are personal data (bible row 353). The lists below show the KIND of leave only. The
  note is read only on the person's own side of the page, and a certificate is opened only by the certificate viewer (the shared Lightbox),
  which is drawn only when `loadProofFileId` hands this viewer the id; each open leaves a row in the activity log.
*/
export default async function LeavePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  // T-617: the route is open by decision (every signed-in person sees their OWN leave); the manager half below is drawn only for `manage_attendance`.
  const { actor, refusal } = await requirePageAccess('/attendance/leave');
  if (refusal) return refusal;
  const limitedTo = await limitedAudienceForAdmin(actor, '/attendance/leave');

  const mine = await loadMine(actor);
  const isManager = await holdsManageAttendance(actor);

  // T-771 S1: only the stores where this manager holds manage_attendance (not every store of the org); no top-bar store there is one honest sentence.
  const stores = isManager ? await withOrgPrincipal(actor.orgId, (tx) => heldStoresIncludingClosed(tx, actor, ['manage_attendance'])) : [];
  let storeId: string | undefined;
  let storeRefusal: ReactNode = null;
  if (isManager) {
    const vs = await viewingStoreFor(actor, sp.store, stores);
    if ('refusal' in vs) storeRefusal = vs.refusal;
    else storeId = vs.storeId;
  }
  const today = toBusinessDate();
  const from = sp.from || `${today.slice(0, 7)}-01`;
  const to = sp.to || addDays(today, 60);

  let groups: RequestGroup[] = [];
  let roster: Awaited<ReturnType<typeof loadRoster>> = [];
  let managerError: string | null = null;
  if (isManager && storeId) {
    try {
      groups = groupByRequest(await loadStoreLeave(actor, { storeId, from, to }));
      roster = await loadRoster(actor, storeId);
    } catch {
      managerError = 'You do not manage attendance at this store, so its leave is not shown.';
    }
  }
  // The certificate id, per request, only for a viewer the T-436 decision lets open it (decide only: no audit row is written here).
  const proofFileIds = new Map<string, string>();
  let proofError: string | null = null;
  for (const g of groups) {
    if (!g.hasProof) continue;
    // T-663 S-15: a failed lookup is not "no certificate": one sentence on the page says the certificates could not be checked.
    try {
      const id = await loadProofFileId(actor, g.requestId);
      if (id) proofFileIds.set(g.requestId, id);
    } catch (err) {
      proofError = serverFailureSentence(err);
    }
  }
  const pending = groups.filter((g) => g.status === 'pending');
  // The balance a manager needs to decide a pending request: that person's Service Incentive Leave in the year of its first date.
  const balances = new Map<string, { entitlement: number; used: number; remaining: number }>();
  for (const g of pending) {
    const year = Number((g.dates[0] ?? g.restDays[0] ?? today).slice(0, 4));
    const key = `${g.personId}:${year}`;
    if (!balances.has(key)) {
      const b = await loadBalanceOf(actor, g.personId, year);
      if (b) balances.set(key, b);
    }
  }
  // One request in full (the only place a note is shown). A refusal comes back as null: "not available", never a half-view.
  const wanted = sp.request && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sp.request) ? sp.request : null;
  const detail = wanted ? await loadRequestDetail(actor, wanted) : null;
  const approved = groups.filter((g) => g.status === 'approved');
  const kinds = mine.types;

  const canRequestLeave = mine.employments.length > 0;
  const canRecordLeave = isManager && !managerError && !storeRefusal;
  const leaveActions =
    canRequestLeave || canRecordLeave ? (
      <>
        {canRequestLeave && (
          <FormModal trigger="Request leave" title="Request leave" size="lg">
            <CheckedForm rules={ATTENDANCE_LEAVE_REQUEST_RULES} action={requestLeaveAction} className="space-y-4">
              <FormGrid>
                <FormSection title="Leave request">
                  {mine.employments.length > 1 ? (
                    <Field label="Job" size="M">
                      <Select name="employmentId" className="w-full">
                        {mine.employments.map((e) => (
                          <option key={e.employmentId} value={e.employmentId}>
                            {e.storeName}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  ) : (
                    <input type="hidden" name="employmentId" value={mine.employments[0]!.employmentId} />
                  )}
                  <Field label="Kind of leave" size="M">
                    <Select name="leaveType" className="w-full">
                      {kinds.map((k) => (
                        <option key={k.code} value={k.code}>
                          {k.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </FormSection>
                <FormSection title="Dates and entitlement">
                  <Field size="S" rule={ATTENDANCE_LEAVE_REQUEST_RULES.from} label="First day">
                    <Input {...nativeAttrs(ATTENDANCE_LEAVE_REQUEST_RULES.from)} type="date" className="w-full" />
                  </Field>
                  <Field size="S" rule={ATTENDANCE_LEAVE_REQUEST_RULES.to} label="Last day" hint="Leave empty for a single day.">
                    <Input {...nativeAttrs(ATTENDANCE_LEAVE_REQUEST_RULES.to)} type="date" className="w-full" />
                  </Field>
                  <Field label="Days in that range you have off anyway" hint="Dates like 2026-03-04, 2026-03-05 - not counted as leave." size="M">
                    <Input name="restDays" className="w-full" />
                  </Field>
                  <Field size="S" rule={ATTENDANCE_LEAVE_REQUEST_RULES.birthDate} label="Date of the birth" hint="Maternity and paternity leave only.">
                    <Input {...nativeAttrs(ATTENDANCE_LEAVE_REQUEST_RULES.birthDate)} type="date" className="w-full" />
                  </Field>
                </FormSection>
                <FormSection title="Note">
                  <Field label="Reason or medical note" hint="Only you and your managers can read this." size="L">
                    <Textarea name="note" rows={2} className="w-full" />
                  </Field>
                </FormSection>
              </FormGrid>
              <DialogActions>
                <SubmitButton variant="primary">
                  Request leave
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        )}
        {canRecordLeave && (
          <FormModal
            trigger="Record leave"
            triggerVariant={canRequestLeave ? 'secondary' : 'primary'}
            title="Record an absence that already happened"
            size="lg"
          >
            <CheckedForm rules={ATTENDANCE_LEAVE_RECORD_RULES} action={recordLeaveAction} className="space-y-4">
              <FormGrid>
                <Field label="Person" size="M">
                  <Select name="employmentId" className="w-full">
                    {roster.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.displayName} ({r.staffCode})
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Kind" size="M">
                  <Select name="leaveType" className="w-full">
                    <option value="no_show">Absent without notice</option>
                    {kinds.map((k) => (
                      <option key={k.code} value={k.code}>
                        {k.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="First day" size="S" rule={ATTENDANCE_LEAVE_RECORD_RULES.from}>
                  <Input type="date" {...nativeAttrs(ATTENDANCE_LEAVE_RECORD_RULES.from)} className="w-full" />
                </Field>
                <Field label="Last day" size="S" hint="Leave empty for a single day." rule={ATTENDANCE_LEAVE_RECORD_RULES.to}>
                  <Input type="date" {...nativeAttrs(ATTENDANCE_LEAVE_RECORD_RULES.to)} className="w-full" />
                </Field>
                <Field label="Pay" size="M">
                  <Select name="pay" defaultValue="" className="w-full">
                    <option value="">As the kind decides</option>
                    <option value="paid">Paid</option>
                    <option value="unpaid">Unpaid</option>
                  </Select>
                </Field>
                <Field label="Date of the birth" size="S" hint="Maternity and paternity only." rule={ATTENDANCE_LEAVE_RECORD_RULES.birthDate}>
                  <Input type="date" {...nativeAttrs(ATTENDANCE_LEAVE_RECORD_RULES.birthDate)} className="w-full" />
                </Field>
                <Field label="Note" hint="Only managers of this store can read it." size="L">
                  <Textarea name="note" rows={2} className="w-full" />
                </Field>
              </FormGrid>
              <DialogActions>
                <SubmitButton variant="primary">
                  Record absence
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        )}
      </>
    ) : undefined;

  return (
    <Page
      density="table"
      title="Leave"
      description="Ask for a day off, and see where your request stands. Managers decide requests and record absences here. The monthly and yearly limits and the 5 paid Service Incentive Leave days are checked when a manager approves."
      actions={leaveActions}
    >
      <FlashBanner flash={sp} suppress={isManager && groups.some((g) => (g.status === 'pending' && typedFor(sp, LEAVE_DECISION, g.requestId, actor.personId) !== null) || (g.status === 'approved' && typedFor(sp, LEAVE_VOID, g.requestId, actor.personId) !== null))} />

      {limitedTo && (
        <Banner tone="info">
          Leave is limited to {limitedTo === 'managers' ? 'managers and admins' : 'admins only'}. Others do not see this page.{' '}
          <a href="/settings/pages" className="inline-flex min-h-11 items-center text-sm underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
            Staff pages
          </a>
        </Banner>
      )}

      {wanted && (
        <section className="space-y-2 rounded border border-surface-border p-4">
          <h2 className="text-lg font-semibold">Request details</h2>
          {detail ? (
            <>
              <p className="text-sm">
                {labelFor(mine.types, detail.leaveType)} · <Badge status={detail.status} />
                {detail.hasProof ? <span className="ml-2 text-xs text-neutral-500">Proof attached</span> : null}
              </p>
              <p className="text-xs tabular-nums text-neutral-500">{detail.days.map((d) => formatBusinessDayLong(d.date)).join(', ')}</p>
              <p className="text-sm">
                <span className="text-neutral-500">Reason or note: </span>
                {detail.note ?? 'none'}
              </p>
            </>
          ) : (
            <p className="text-sm text-neutral-500">This request is not available to you.</p>
          )}
        </section>
      )}

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">My leave</h2>
        {mine.employments.length > 0 && (
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            Service Incentive Leave {mine.year}: <strong>{mine.balance.remaining}</strong> of {mine.balance.entitlement} paid days left.
            Unused days are paid out in cash at year end.
          </p>
        )}
        {mine.employments.length === 0 && (
          <p className="rounded border border-dashed border-surface-border p-4 text-center text-sm text-neutral-500">
            You have no open job on record, so there is nothing to request leave against.
          </p>
        )}

        {mine.requests.length > 0 && (
          <Table label="My leave requests">
            <thead>
              <tr>
                <Th>Dates</Th>
                <Th>Leave type</Th>
                <Th>Status</Th>
                <Th>Proof</Th>
                <Th>Actions</Th>
              </tr>
            </thead>
            <tbody>
              {mine.requests.map((r) => (
                <LinkRow key={r.requestId}>
                  <Td className="tabular-nums">
                    <RowLink href={`/attendance/leave?request=${r.requestId}`}>
                      {r.firstDate === r.lastDate ? formatBusinessDayLong(r.firstDate) : `${formatBusinessDayLong(r.firstDate)} to ${formatBusinessDayLong(r.lastDate)}`}
                    </RowLink>
                    <span className="text-neutral-500"> ({r.dayCount} {r.dayCount === 1 ? 'day' : 'days'})</span>
                  </Td>
                  <Td>{labelFor(mine.types, r.leaveType)}</Td>
                  <Td>
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge status={r.status} />
                      {r.status === 'approved' && <PayBadge paid={r.paid === true} />}
                    </span>
                  </Td>
                  <Td className="text-xs text-neutral-500">{r.hasProof ? 'Proof attached' : null}</Td>
                  <Td>
                    <span className="flex flex-wrap items-center gap-2">
                      {r.status === 'pending' && (
                        <RowAction>
                          <form action={cancelLeaveAction}>
                            <input type="hidden" name="requestId" value={r.requestId} />
                            <SubmitButton variant="secondary">
                              Cancel
                            </SubmitButton>
                          </form>
                        </RowAction>
                      )}
                    </span>
                  </Td>
                </LinkRow>
              ))}
            </tbody>
          </Table>
        )}
      </section>

      {isManager && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Decide leave</h2>
          <form method="get" className="flex flex-wrap items-end gap-4">
            <input type="hidden" name="store" value={storeId} />
            <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs uppercase tracking-wide text-neutral-500">
              From
              <Input name="from" type="date" defaultValue={from} className="w-full" />
            </label>
            <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs uppercase tracking-wide text-neutral-500">
              to
              <Input name="to" type="date" defaultValue={to} className="w-full" />
            </label>
            <Button type="submit" variant="secondary">
              Show
            </Button>
          </form>

          {storeRefusal}
          {managerError && <p className="rounded border border-warning p-4 text-sm text-warning-ink">{managerError}</p>}
          {proofError && <p role="alert" className="rounded border border-warning p-4 text-sm text-warning-ink">Couldn&apos;t check the medical certificates just now. {proofError}</p>}

          {!managerError && storeId && (
            <p>
              <a href={`/attendance/leave/export?store=${storeId}&from=${from}&to=${to}`} className={NAV_LINK}>
                Download this register as CSV
              </a>
            </p>
          )}

          {!managerError && !storeRefusal && (
            <>
              <div className="space-y-2">
                <h3 className="font-medium">
                  Waiting for a decision <span className="text-sm font-normal text-neutral-500">({pending.length})</span>
                </h3>
                {pending.length === 0 ? (
                  <EmptyState size="sm" illustration="calendar" title="Nothing is waiting in this period." />
                ) : (
                  <Table label="Leave waiting for a decision">
                    <thead>
                      <tr>
                        <Th>Person</Th>
                        <Th>Kind</Th>
                        <Th>Dates</Th>
                        <Th>Status</Th>
                      </tr>
                    </thead>
                    {pending.map((g) => {
                      // T-767 S2b: a refused decision reopens THIS request's Decide window with what was typed (the action keeps it, keyed by the request id).
                      const decided = typedFor(sp, LEAVE_DECISION, g.requestId, actor.personId);
                      const kept = decided?.kind === 'typed' ? decided.fields : {};
                      const decision = (name: string): string | undefined => {
                        const v = kept[name];
                        return typeof v === 'string' ? v : undefined;
                      };
                      return (
                      <tbody key={g.requestId}>
                        <RequestCells group={g} kinds={kinds} />
                        <tr>
                          <Td colSpan={4} className="space-y-2">
                            <PendingFacts group={g} balance={balances.get(`${g.personId}:${(g.dates[0] ?? g.restDays[0] ?? today).slice(0, 4)}`)} />
                            <FormModal
                              trigger="Decide"
                              triggerVariant="secondary"
                              triggerIcon={null}
                              triggerLabel={`Decide: ${g.personName}`}
                              title={`Decide: ${g.personName}`}
                              size="md"
                              defaultOpen={decided !== null}
                            >
                              {decided !== null && <FlashBanner flash={sp} />}
                              <KeepSiblingForms className="space-y-8">
                                <form action={approveLeaveAction} className="space-y-4">
                                  <input type="hidden" name="requestId" value={g.requestId} />
                                  <Field label="Pay" className="text-sm">
                                    <Select name="pay" defaultValue={decision('pay') ?? ''} className="w-full">
                                      <option value="">Pay as the kind decides</option>
                                      <option value="paid">Approve as paid</option>
                                      <option value="unpaid">Approve as unpaid</option>
                                    </Select>
                                  </Field>
                                  <DialogActions>
                                    <SubmitButton variant="primary">
                                      Approve
                                    </SubmitButton>
                                  </DialogActions>
                                </form>
                                <Certificate group={g} storeId={storeId ?? ''} proofFileId={proofFileIds.get(g.requestId) ?? null} />
                                <form action={rejectLeaveAction} className="space-y-4">
                                  <input type="hidden" name="requestId" value={g.requestId} />
                                  <Field label="Reason (optional)" className="text-sm">
                                    <Input name="reason" defaultValue={decision('reason') ?? ''} className="w-full" />
                                  </Field>
                                  <DialogActions>
                                    <SubmitButton variant="secondary">
                                      Reject
                                    </SubmitButton>
                                  </DialogActions>
                                </form>
                              </KeepSiblingForms>
                            </FormModal>
                          </Td>
                        </tr>
                      </tbody>
                      );
                    })}
                  </Table>
                )}
              </div>

              <div className="space-y-2">
                <h3 className="font-medium">
                  Approved <span className="text-sm font-normal text-neutral-500">({approved.length})</span>
                </h3>
                {approved.length === 0 ? (
                  <EmptyState size="sm" illustration="calendar" title="No approved leave in this period." />
                ) : (
                  <Table label="Approved leave">
                    <thead>
                      <tr>
                        <Th>Person</Th>
                        <Th>Kind</Th>
                        <Th>Dates</Th>
                        <Th>Status</Th>
                      </tr>
                    </thead>
                    {approved.map((g) => {
                      // T-767 S5: the row shows the certificate to look at and ONE Void button; the reason and the certificate's attach form live in the Void window. A refused void reopens it.
                      const voided = typedFor(sp, LEAVE_VOID, g.requestId, actor.personId);
                      const voidKept = voided?.kind === 'typed' && typeof voided.fields.reason === 'string' ? voided.fields.reason : undefined;
                      const proofFileId = proofFileIds.get(g.requestId) ?? null;
                      const when = g.dates[0] ? formatBusinessDayLong(g.dates[0]) : 'no dates';
                      return (
                      <tbody key={g.requestId}>
                        <RequestCells group={g} kinds={kinds} />
                        <tr>
                          <Td colSpan={4}>
                            <div className="flex flex-wrap items-center gap-2">
                              {proofFileId ? <CertificateView fileId={proofFileId} /> : g.hasProof ? <span className="text-xs text-neutral-500">Proof attached</span> : null}
                              <FormModal
                                trigger="Void"
                                triggerVariant="danger"
                                triggerIcon={null}
                                triggerLabel={`Void leave: ${g.personName}, ${when}`}
                                title={`Void leave: ${g.personName}`}
                                size="md"
                                defaultOpen={voided !== null}
                              >
                                {voided !== null && <FlashBanner flash={sp} />}
                                <div className="space-y-8">
                                  <Certificate group={g} storeId={storeId ?? ''} proofFileId={null} />
                                  <CheckedForm rules={ATTENDANCE_LEAVE_VOID_RULES} action={voidLeaveAction} className="space-y-4">
                                    <input type="hidden" name="requestId" value={g.requestId} />
                                    <Field label="Reason to void" rule={ATTENDANCE_LEAVE_VOID_RULES.reason}>
                                      <Input {...nativeAttrs(ATTENDANCE_LEAVE_VOID_RULES.reason)} defaultValue={voidKept ?? ''} placeholder="Why void it?" className="w-full" />
                                    </Field>
                                    <DialogActions>
                                      <SubmitButton variant="secondary">
                                        Void
                                      </SubmitButton>
                                    </DialogActions>
                                  </CheckedForm>
                                </div>
                              </FormModal>
                            </div>
                          </Td>
                        </tr>
                      </tbody>
                      );
                    })}
                  </Table>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </Page>
  );
}

function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** What the manager needs beside the buttons: the person's paid-leave balance, and where the reason is. */
function PendingFacts({ group, balance }: { group: RequestGroup; balance: { entitlement: number; used: number; remaining: number } | undefined }) {
  return (
    <p className="text-xs text-neutral-500">
      {balance ? `Service Incentive Leave: ${balance.remaining} of ${balance.entitlement} paid days left. ` : ''}
      <a href={`/attendance/leave?request=${group.requestId}`} className={ACTION_LINK}>
        Read the reason
      </a>
    </p>
  );
}

function PayBadge({ paid }: { paid: boolean }) {
  return <Badge tone={paid ? 'success' : 'closed'} label={paid ? 'Paid' : 'Unpaid'} className="ml-2" />;
}

function RequestCells({ group, kinds }: { group: RequestGroup; kinds: readonly { code: string; label: string }[] }) {
  return (
    <tr>
      <Td className="font-medium">{group.personName}</Td>
      <Td>{labelFor(kinds, group.leaveType)}</Td>
      <Td className="text-xs tabular-nums text-muted">
        {group.dates.map(formatBusinessDayLong).join(', ') || '—'}
        {group.restDays.length > 0 ? ` · rest days: ${group.restDays.map(formatBusinessDayLong).join(', ')}` : ''}
      </Td>
      <Td>
        <Badge status={group.status} />
        {group.status === 'approved' && <PayBadge paid={group.paid} />}
        {group.clash && <Badge tone="warning" label="Punches that day" className="ml-2" />}
      </Td>
    </tr>
  );
}

/** Attach a certificate photo (a manager's act) and, when the deciding loader handed over an id, a button that opens it in the Lightbox. */
function Certificate({ group, storeId, proofFileId }: { group: RequestGroup; storeId: string; proofFileId: string | null }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <form action={attachLeaveDocumentAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="requestId" value={group.requestId} />
        <PhotoUpload name="certificate" purpose="leave_document" label="Medical certificate" storeId={storeId} />
        <SubmitButton variant="secondary">
          Attach certificate
        </SubmitButton>
      </form>
      {group.hasProof && !proofFileId && <span className="text-xs text-neutral-500">Proof attached</span>}
      {proofFileId && <CertificateView fileId={proofFileId} />}
    </div>
  );
}

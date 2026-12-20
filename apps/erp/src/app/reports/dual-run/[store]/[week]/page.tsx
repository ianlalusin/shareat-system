import Link from 'next/link';
import { notFound } from 'next/navigation';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { dualRunWeekView, mayRecordDualRunDisposition } from '@shareat/domain';
import { reportScope, runReport } from '../../../lib';
import { recordDualRunDispositionAction } from '../../actions';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { EmptyState } from '@/components/reports/EmptyState';
import { Page } from '@/components/shell/Page';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { CheckedForm } from '@/components/forms';
import { Badge, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, NumTd, Select, Table, Td, Textarea, Th } from '@/components/ui';
import { REPORTS_DUAL_RUN_DISPOSITION_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { DUAL_RUN_DISPOSITION, dispositionRecord } from '../../typed-forms';
import { FAMILY_LABEL, VerdictBadge, isMonday, manilaDateTime, peso } from '../../ui';

export const metadata = { title: 'Dual run week — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  version?: string;
}

const KIND_TITLE: Record<string, string> = {
  cash_bank: 'Cash and bank',
  staff_cash: 'Staff cash',
  sales_tender: 'Sales by tender',
  expense_category: 'Expenses by category',
  ap_supplier: 'Suppliers (payables)',
  inventory_basis: 'Inventory basis',
  unassigned_store: 'Not assigned to a store',
};

/**
 * T-392 S5 - one store-week: every line of the compare report with v1, v2, the difference and its class, per-day states,
 * the version history, and (administrators only, current version only) a form to record a disposition.
 * The form is a hint; `recordDualRunDisposition` re-checks the role, both capabilities and the line.
 */
export default async function DualRunWeekPage({
  params,
  searchParams,
}: {
  params: Promise<{ store: string; week: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { store: storeParam, week: weekParam } = await params;
  let code: string;
  let week: string;
  try {
    code = decodeURIComponent(storeParam);
    week = decodeURIComponent(weekParam);
  } catch {
    notFound();
  }
  if (!isMonday(week)) notFound();
  const sp = await withFlash(searchParams, { getKeys: ['version'] });

  const scope = await reportScope(`/reports/dual-run/${storeParam}/${weekParam}`, 'view_financial_reports', undefined);

  if ('refusal' in scope) return scope.refusal;
  const store = scope.stores.find((s) => s.code === code);
  if (!store) notFound();

  const { view, canRecord } = await runReport(scope.actor.orgId, async (tx) => {
    const v = await dualRunWeekView(tx, scope.actor, { storeId: store.id, weekStart: week, ...(sp.version ? { versionId: sp.version } : {}) });
    const may = v && v.report.isCurrent ? await mayRecordDualRunDisposition(tx, scope.actor, store.id) : false;
    return { view: v, canRecord: may };
  });

  if (!view) {
    if (sp.version) notFound();
    return (
      <Page density="wide">
        <h1 className="text-2xl font-semibold">
          {store.name} · week of {formatBusinessDayLong(week)}
        </h1>
        <EmptyState message="No compare report for this store and week yet." />
        <Link href="/reports/dual-run" className="inline-flex min-h-11 items-center text-sm underline">
          Back to the weeks
        </Link>
      </Page>
    );
  }

  // T-767 S2b: a refused disposition reopens THAT line's Decide window with what was typed (the action keeps it, keyed by the line).
  const kept = (l: { kind: string; lineKey: string }, name: string): string | undefined => {
    const t = typedFor(sp, DUAL_RUN_DISPOSITION, dispositionRecord(l.kind, l.lineKey), scope.actor.personId);
    const v = t?.kind === 'typed' ? t.fields[name] : undefined;
    return typeof v === 'string' ? v : undefined;
  };

  const groups = new Map<string, typeof view.lines>();
  for (const l of view.lines) groups.set(l.kind, [...(groups.get(l.kind) ?? []), l]);

  return (
    <Page density="wide">
      <div>
        <h1 className="text-2xl font-semibold">
          {view.store.name} · week of {formatBusinessDayLong(view.report.weekStart)}
        </h1>
        <p className="mt-1 text-sm text-muted">
          To {formatBusinessDayLong(view.report.through)}. {view.report.comparedDays} compared day{view.report.comparedDays === 1 ? '' : 's'}. Report made{' '}
          {manilaDateTime(view.report.createdAt)}.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <VerdictBadge verdict={view.report.verdict} />
          {!view.report.isCurrent ? <Badge tone="warning" label="Older version (read only)" /> : null}
          <Link href="/reports/dual-run" className="inline-flex min-h-11 items-center text-sm underline">
            All weeks
          </Link>
          {!view.report.isCurrent ? (
            <Link href={`/reports/dual-run/${encodeURIComponent(view.store.code)}/${view.report.weekStart}`} className="inline-flex min-h-11 items-center text-sm underline">
              Show the current version
            </Link>
          ) : null}
        </div>
      </div>

      <FlashBanner flash={sp} suppress={canRecord && view.report.isCurrent && view.lines.some((l) => l.dispositionable && typedFor(sp, DUAL_RUN_DISPOSITION, dispositionRecord(l.kind, l.lineKey), scope.actor.personId) !== null)} />

      {view.versions.length > 1 ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">Versions</h2>
          <ul className="flex flex-col gap-1 text-sm">
            {view.versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-surface-border py-1">
                <span>
                  {v.id === view.report.id ? (
                    <span className="font-semibold">{manilaDateTime(v.createdAt)}</span>
                  ) : (
                    <Link
                      href={`/reports/dual-run/${encodeURIComponent(view.store.code)}/${view.report.weekStart}?version=${v.id}`}
                      className="inline-flex min-h-11 items-center text-sm underline"
                    >
                      {manilaDateTime(v.createdAt)}
                    </Link>
                  )}
                  {v.isCurrent ? ' (current)' : ''}
                </span>
                <span className="flex items-center gap-2">
                  <span className="text-xs text-muted">{v.changes.length === 0 ? 'first report' : v.changes.join(' · ')}</span>
                  <VerdictBadge verdict={v.verdict} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {view.lines.length === 0 ? <EmptyState message="This report has no lines." /> : null}

      {[...groups.entries()].map(([kind, lines]) => (
        <section key={kind} className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">{KIND_TITLE[kind] ?? kind}</h2>
          <Table label={`${KIND_TITLE[kind] ?? kind} lines`}>
            <thead>
              <tr>
                <Th>Line</Th>
                <Th>Class</Th>
                <Th numeric>Old system</Th>
                <Th numeric>New system</Th>
                <Th numeric>Difference</Th>
                <Th>Why</Th>
              </tr>
            </thead>
            <tbody>
              {lines.flatMap((l) => {
                const showForm = canRecord && view.report.isCurrent && l.dispositionable;
                const rows = [
                  <tr key={`${l.kind}|${l.lineKey}`}>
                    <Td className="align-top">
                      <p className="break-words font-medium">{l.label}</p>
                      {l.label !== l.lineKey ? <p className="break-all text-xs text-muted">{l.lineKey}</p> : null}
                    </Td>
                    <Td className="align-top">
                      <Badge
                        tone={l.family === 'tie' ? 'success' : l.family === 'open' ? 'danger' : l.family === 'defect' ? 'warning' : 'info'}
                        label={`${FAMILY_LABEL[l.family] ?? l.family}: ${l.class}`}
                      />
                    </Td>
                    <NumTd className="align-top">{peso(l.v1)}</NumTd>
                    <NumTd className="align-top">{peso(l.v2)}</NumTd>
                    <NumTd className="align-top font-semibold">{peso(l.delta)}</NumTd>
                    <Td className="align-top text-xs">
                      <p className="text-muted">{l.autoReason ?? l.meaning}</p>
                      {l.reCheck ? (
                        <p className="mt-2 rounded-md bg-warning-soft px-2 py-2 text-warning-ink">
                          Re-check: the amount changed since the last disposition, so it no longer applies.
                        </p>
                      ) : null}
                      {l.latestDisposition ? (
                        <p className="mt-2">
                          Latest disposition: <span className="font-medium">{l.latestDisposition.class} {l.latestDisposition.ref}</span> at{' '}
                          {peso(l.latestDisposition.deltaAt)} — {l.latestDisposition.note}
                        </p>
                      ) : null}
                      {l.pending.length > 0 ? (
                        <p className="mt-1 text-muted">Applies from the next compare run: {l.pending.map((p) => `${p.class} ${p.ref}`).join(', ')}.</p>
                      ) : null}
                    </Td>
                  </tr>,
                ];
                if (l.perDay.length > 0 || showForm) {
                  rows.push(
                    <tr key={`${l.kind}|${l.lineKey}|more`}>
                      <Td colSpan={6} className="text-sm">
                        {l.perDay.length > 0 ? (
                          <details className="mt-2">
                            <summary className="min-h-11 cursor-pointer content-center text-xs font-medium underline">Per day ({l.perDay.length})</summary>
                            <ul className="mt-1 flex flex-col gap-1 text-xs tabular-nums">
                              {l.perDay.map((d) => (
                                <li key={d.date} className="flex flex-wrap justify-between gap-2 border-b border-surface-border py-1">
                                  <span>
                                    {formatBusinessDayLong(d.date)} · {d.state}
                                  </span>
                                  <span>
                                    {peso(d.v1)} / {peso(d.v2)} / <span className="font-semibold">{peso(d.delta)}</span>
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </details>
                        ) : null}

                        {showForm ? (
                          <FormModal
                            trigger="Decide"
                            triggerVariant="secondary"
                            triggerIcon={null}
                            triggerLabel={`Decide: ${l.label}`}
                            title={`Decide: ${l.label}`}
                            description="Record a disposition (counts from the next compare run)"
                            size="md"
                            defaultOpen={typedFor(sp, DUAL_RUN_DISPOSITION, dispositionRecord(l.kind, l.lineKey), scope.actor.personId) !== null}
                          >
                            {typedFor(sp, DUAL_RUN_DISPOSITION, dispositionRecord(l.kind, l.lineKey), scope.actor.personId) !== null && <FlashBanner flash={sp} />}
                            <CheckedForm rules={REPORTS_DUAL_RUN_DISPOSITION_RULES} action={recordDualRunDispositionAction} className="space-y-4">
                              <input type="hidden" name="storeId" value={view.store.id} />
                              <input type="hidden" name="weekStart" value={view.report.weekStart} />
                              <input type="hidden" name="kind" value={l.kind} />
                              <input type="hidden" name="lineKey" value={l.lineKey} />
                              <FormGrid>
                                <Field label="Whose defect">
                                  <Select name="class" defaultValue={kept(l, 'class') ?? 'V2_DEFECT'} className="w-full">
                                    <option value="V1_DEFECT">V1_DEFECT (old system is wrong)</option>
                                    <option value="V2_DEFECT">V2_DEFECT (new system is wrong)</option>
                                  </Select>
                                </Field>
                                <Field label="Defect reference" rule={REPORTS_DUAL_RUN_DISPOSITION_RULES.ref}>
                                  {/* The browser pattern is the rule's own regex (anchored by HTML), so it is never stricter than the server. */}
                                  <Input {...nativeAttrs(REPORTS_DUAL_RUN_DISPOSITION_RULES.ref)} defaultValue={kept(l, 'ref')} pattern="DEF-[0-9]+" placeholder="DEF-123" className="w-full" />
                                </Field>
                                <Field label="Note" span="full" rule={REPORTS_DUAL_RUN_DISPOSITION_RULES.note}>
                                  <Textarea {...nativeAttrs(REPORTS_DUAL_RUN_DISPOSITION_RULES.note)} defaultValue={kept(l, 'note')} className="w-full" />
                                </Field>
                              </FormGrid>
                              <DialogActions>
                                <SubmitButton variant="primary">
                                  Record
                                </SubmitButton>
                              </DialogActions>
                            </CheckedForm>
                          </FormModal>
                        ) : null}
                      </Td>
                    </tr>,
                  );
                }
                return rows;
              })}
            </tbody>
          </Table>
        </section>
      ))}
    </Page>
  );
}

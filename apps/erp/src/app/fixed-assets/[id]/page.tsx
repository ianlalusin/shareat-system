// busiest-first: state-driven: the card for the current step (In service, Terms, Schedule) is first. (T-683)
import { notFound } from 'next/navigation';
import { ASSET_CATEGORIES } from '@shareat/db';
import { formatMoney, money, subtract } from '@shareat/core/money';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { buildSchedule } from '@shareat/domain';
import { requirePageAccess } from '../../../lib/page-access';
import { disposeAssetAction, saveAssetAction } from '../actions';
import { CATEGORY_LABEL, INTERVAL_LABEL, getAsset, listStores } from '../lib';
import { DetailLayout } from '@/components/shell/DetailLayout';
import { Page } from '@/components/shell/Page';
import { CheckedForm, EditableRecord, FieldCheck } from '@/components/forms';
import {
  ASSET_DISPOSE_RULES,
  ASSET_EDIT_SERVICE_RULES,
  ASSET_TERMS_RULES,
  mergeFieldRules,
  nativeAttrs,
  type FieldRule,
} from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';
import { Badge, Banner, Button, ConfirmDestructive, FlashBanner, Input, Select, Textarea } from '@/components/ui';
import { typedFor } from '@/lib/keep-typing';
import { ASSET_EDIT, ASSET_EDIT_FIELD_IDS } from '../typed-forms';
import { NAV_LINK } from '@/components/action-link';

export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  ok?: string;
  /** Set by `saveAssetAction` when a reversal needs confirming — `setAssetInService`'s own refusal text. */
  confirm?: string;
  plan?: string;
  field?: string;
}

export default async function AssetDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/fixed-assets/${id}`);
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;

  const found = await getAsset(actor.orgId, id);
  if (!found) notFound();
  const { asset, accumulated, periods } = found;

  const stores = await listStores(actor.orgId);
  const store = stores.find((s) => s.id === asset.storeId);
  const carry = new URLSearchParams();
  if (sp.store) carry.set('store', sp.store);

  const cost = money(asset.cost ?? '0');
  const bookValue = subtract(cost, money(accumulated));
  const isActive = asset.status === 'active';
  const isHeld = isActive && asset.inServiceOn === null;

  // The full schedule, so the screen can show what is still owed rather than only what has been
  // charged. Pure — no database, and it is the SAME function the posting uses, so what is shown
  // here and what will be posted cannot disagree.
  // ⭐ T-346 S2 (DEF-427) — starts from `in_service_on`, not `acquired_on`. A HELD asset
  // (`in_service_on IS NULL`) has no schedule at all: it depreciates nothing until it is.
  const schedule =
    asset.inServiceOn && asset.cost
      ? buildSchedule({
          startsOn: asset.inServiceOn,
          cost,
          salvageValue: money(asset.salvageValue ?? '0'),
          usefulLifeMonths: asset.usefulLifeMonths,
          interval: asset.interval,
        })
      : [];
  const postedSet = new Set(periods);
  const typed = typedFor(sp, ASSET_EDIT, asset.id, actor.personId);
  const editRules = mergeFieldRules('fixed-assets.edit', ASSET_TERMS_RULES, ASSET_EDIT_SERVICE_RULES);
  // The flash names the control a refusal marks; only this form's own controls count.
  const errorField = sp.field && (Object.values(ASSET_EDIT_FIELD_IDS) as string[]).includes(sp.field) ? sp.field : undefined;

  return (
    <Page view="detail" density="table">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <a data-screen-return href={`/fixed-assets?${carry.toString()}`} className={NAV_LINK}>
            Fixed assets
          </a>
          <h1 className="mt-1 flex flex-wrap items-center gap-3 text-2xl font-semibold">
            {asset.name}
            <Badge status={asset.status} />
            {asset.needsReview && (
              <Badge
                tone="warning"
                label="Needs review"
              />
            )}
          </h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {CATEGORY_LABEL[asset.category] ?? asset.category} · {store?.name ?? '—'} · acquired{' '}
            {asset.acquiredOn ? formatBusinessDayLong(asset.acquiredOn) : '—'}
          </p>
      {isActive && (
        <div className="max-sm:w-full max-sm:[&>span]:flex max-sm:[&>span>button]:w-full">
          {/* T-689 S2: ONE Edit button for the asset (terms + when it goes into service). Dispose stays its own section below. */}
          <EditableRecord
            action={saveAssetAction}
            label={asset.name}
            editText="Edit asset"
            hidden={{
              assetId: asset.id,
              filterStore: sp.store ?? '',
              // M1: what this form is OPENED with; the save writes only what the person changed since.
              o_name: asset.name,
              o_category: asset.category,
              o_usefulLifeMonths: String(asset.usefulLifeMonths),
              o_interval: asset.interval,
              o_salvageValue: asset.salvageValue ?? '',
              o_notes: asset.notes ?? '',
              o_mode: asset.inServiceSource ?? 'acquired',
              o_inServiceOn: asset.inServiceOn ?? '', ...(sp.confirm ? { confirmedPlan: sp.plan ?? '' } : {}) }}
            typed={typed}
            rules={editRules}
            errorField={errorField}
            errorText={sp.error}
          >
            <div className="space-y-8 [&>section+section]:border-t [&>section+section]:border-surface-border [&>section+section]:pt-8">
              <section aria-labelledby="edit-terms" className="space-y-4">
                <div>
                  <h2 id="edit-terms" className="text-sm font-medium">Depreciation terms</h2>
                  {/* Changing a life does NOT rewrite what has already posted. Past periods are history; the remaining ones re-derive from the new terms. */}
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Changing the life or interval affects periods not yet posted. Entries already posted are history and are not rewritten.
                  </p>
                </div>
                <Field label="Name" rule={ASSET_TERMS_RULES.name}>
                  <Input {...nativeAttrs(ASSET_TERMS_RULES.name)} id={ASSET_EDIT_FIELD_IDS.name} defaultValue={asset.name} className="w-full" />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Category">
                    <Select id={ASSET_EDIT_FIELD_IDS.category} name="category" defaultValue={asset.category} className="w-full">
                      {ASSET_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {CATEGORY_LABEL[c] ?? c}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Useful life (months)" rule={ASSET_TERMS_RULES.usefulLifeMonths}>
                    <input
                      {...nativeAttrs(ASSET_TERMS_RULES.usefulLifeMonths)}
                      id={ASSET_EDIT_FIELD_IDS.usefulLifeMonths}
                      defaultValue={asset.usefulLifeMonths}
                      className="w-full rounded-[10px] border border-field-border bg-field px-3 py-2 min-h-11 text-sm text-ink"
                    />
                  </Field>
                  <Field label="Interval">
                    <Select id={ASSET_EDIT_FIELD_IDS.interval} name="interval" defaultValue={asset.interval} className="w-full">
                      {(['monthly', 'quarterly', 'semiannual', 'annually'] as const).map((i) => (
                        <option key={i} value={i}>
                          {INTERVAL_LABEL[i]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Salvage value" rule={ASSET_TERMS_RULES.salvageValue}>
                    <Input {...nativeAttrs(ASSET_TERMS_RULES.salvageValue)} id={ASSET_EDIT_FIELD_IDS.salvageValue} defaultValue={asset.salvageValue ?? ''} className="w-full" />
                  </Field>
                </div>
                <Field label="Notes">
                  <Textarea name="notes" rows={2} defaultValue={asset.notes ?? ''} className="w-full" />
                </Field>
              </section>

              <section aria-labelledby="edit-in-service" className="space-y-4">
                <div>
                  <h2 id="edit-in-service" className="text-sm font-medium">When it goes into service</h2>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Change this only to correct the start. A reason is required when you do.
                  </p>
                </div>
                {/* A select, not radios: a native radio's box is unresolvable-by-construction for the touch-target sweep (Ian's ruling 6.1, T-262). */}
                <Field label="Goes into service">
                  <Select id={ASSET_EDIT_FIELD_IDS.inServiceMode} name="mode" defaultValue={asset.inServiceSource ?? 'acquired'} className="w-full">
                    <option value="acquired">On the acquisition date ({asset.acquiredOn ? formatBusinessDayLong(asset.acquiredOn) : '—'})</option>
                    <option value="store_opening">When the store opens</option>
                    <option value="set">On a date I choose</option>
                  </Select>
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Date you set" hint="Used only when you choose a date above" rule={ASSET_EDIT_SERVICE_RULES.inServiceOn}>
                    <Input type="date" {...nativeAttrs(ASSET_EDIT_SERVICE_RULES.inServiceOn)} id={ASSET_EDIT_FIELD_IDS.inServiceOn} defaultValue={asset.inServiceOn ?? ''} className="w-full" />
                  </Field>
                  <Field label="Reason" hint="Needed only if you change the start" rule={ASSET_EDIT_SERVICE_RULES.reason}>
                    <Input {...nativeAttrs(ASSET_EDIT_SERVICE_RULES.reason)} id={ASSET_EDIT_FIELD_IDS.reason} defaultValue="" className="w-full" />
                  </Field>
                </div>
              </section>
            </div>
          </EditableRecord>
        </div>
      )}
        </div>
      </div>

      <FlashBanner flash={sp} />

      {asset.needsReview && (
        <Banner tone="warning">
          <strong className="font-medium">These terms are a standard guess.</strong> This
          asset was added automatically from an expense, so its life and salvage value came from
          policy, not from anyone looking at the item. Editing them below confirms them.
        </Banner>
      )}

      <DetailLayout
        summary={
          /* ⭐ Three figures, and only ONE of them is stored. */
          /* ⚠️ `min-[1440px]:grid-cols-1`: `sm` is a VIEWPORT query, so without it these tiles stay
             three-across inside a 320px rail. T-240 §3.5. */
          <section className="grid gap-4 sm:grid-cols-3 min-[1440px]:grid-cols-1">
            <Figure label="Cost" value={formatMoney(cost)} note="What it cost" />
            <Figure
              label="Accumulated depreciation"
              value={formatMoney(money(accumulated))}
              note="Total depreciation charged so far"
            />
            <Figure
              label="Book value"
              value={formatMoney(bookValue)}
              note="Cost minus depreciation so far"
            />
          </section>
        }
      >
      {/*
        ⚠️ `min-[1440px]:grid-cols-1` HERE TOO, and this one is not in the summary — it is the same
        viewport-vs-container trap one level further in, and it is the only page of the six that has
        it. The rail takes 344px off the record column, so at 1440 these two columns are 376px each,
        their sections 344px inside, and the `sm:grid-cols-2` field pairs below fall to **164px** —
        readable in a screenshot only. Dropping back to one column at exactly the width the rail
        appears puts them back at ~372px. Amendment to T-240 §3.5, reported not silently made.
      */}
      {/* ⭐ T-346 S2 (DEF-427), §3.4/§3.6. HELD means on the books at cost, depreciating nothing,
          until the store opens or someone sets a date directly — not an error state. */}
      <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="font-medium">In service</h2>
        {isHeld ? (
          <p className="text-sm text-warning-ink">
            <strong className="font-medium">Not yet in service.</strong> This asset is on the
            books at cost and depreciates nothing until its store opens, or a date is set below.
          </p>
        ) : (
          <p className="text-sm text-neutral-700 dark:text-neutral-300">
            In service since <strong>{asset.inServiceOn ? formatBusinessDayLong(asset.inServiceOn) : '—'}</strong>
            {asset.inServiceSource === 'store_opening' && " — follows this store's opening date"}
            {asset.inServiceSource === 'acquired' && ' — the acquisition date'}
            {asset.inServiceSource === 'set' && ' — set directly'}
            .
          </p>
        )}

        {isActive && sp.confirm && (
          <>
            <Banner tone="warning">{sp.confirm}</Banner>
            <p className="text-xs text-neutral-500">
              {typed?.kind === 'typed'
                ? 'Nothing is saved yet. The form is open with what you entered: press Save in it to confirm.'
                : 'What you typed could not be carried over. Press Edit asset, enter the terms, start option, date and reason again, then Save to confirm.'}
            </p>
          </>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2 min-[1440px]:grid-cols-1">
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">Depreciation terms</h2>
          <dl className="space-y-2 text-sm">
            {isActive && <Row k="Name" v={asset.name} />}
            <Row k="Category" v={CATEGORY_LABEL[asset.category] ?? asset.category} />
            <Row k="Life" v={`${asset.usefulLifeMonths} months`} />
            <Row k="Interval" v={INTERVAL_LABEL[asset.interval] ?? asset.interval} />
            <Row k="Salvage" v={formatMoney(money(asset.salvageValue ?? '0'))} />
            {!isActive && <Row k="Disposed on" v={asset.disposedOn ? formatBusinessDayLong(asset.disposedOn) : '—'} />}
            {!isActive && <Row k="Reason" v={asset.disposalReason ?? '—'} />}
            {asset.notes && <Row k="Notes" v={asset.notes} />}
          </dl>
        </section>

        <section className="space-y-4">
          <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
            <h2 className="mb-3 font-medium">Schedule</h2>
            {schedule.length === 0 ? (
              <p className="text-sm text-neutral-500 dark:text-neutral-400">
                {isHeld
                  ? 'Not yet in service — nothing to schedule yet.'
                  : 'No schedule — this asset has no cost or in-service date yet.'}
              </p>
            ) : (
              <div className="max-h-80 overflow-y-auto">
                <table className="w-full border-collapse text-sm">
                  <thead className="sticky top-0 bg-surface">
                    <tr className="border-b border-neutral-200 text-left dark:border-neutral-800">
                      <th className="px-2 py-1.5 font-medium">Period</th>
                      <th className="px-2 py-1.5 text-right font-medium">Charge</th>
                      <th className="px-2 py-1.5 font-medium">Posted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schedule.map((p) => (
                      <tr
                        key={p.period}
                        className="border-b border-neutral-100 last:border-0 dark:border-neutral-900"
                      >
                        <td className="px-2 py-1.5 font-mono text-xs">{p.period}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">
                          {formatMoney(p.amount)}
                        </td>
                        <td className="px-2 py-1.5 text-xs">
                          {postedSet.has(p.period) ? (
                            <span className="text-success">Posted</span>
                          ) : (
                            <span className="text-neutral-500 dark:text-neutral-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {isActive && (
            <section className="space-y-3 rounded-lg border border-danger p-4">
              <h2 className="font-medium text-danger">Dispose / write off</h2>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                Removes this asset from the books and records its remaining value of{' '}
                <strong>{formatMoney(bookValue)}</strong> as a loss. Use it for an asset that was
                scrapped or given away. Selling it for money is not handled here.
              </p>
              <CheckedForm rules={ASSET_DISPOSE_RULES} action={disposeAssetAction} className="space-y-3">
                <input type="hidden" name="assetId" value={asset.id} />
                <input type="hidden" name="filterStore" value={sp.store ?? ''} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Disposed on" rule={ASSET_DISPOSE_RULES.disposedOn}>
                    <Input
                      type="date"
                      {...nativeAttrs(ASSET_DISPOSE_RULES.disposedOn)}
                      defaultValue={toBusinessDate()}
                      className="w-full"
                    />
                  </Field>
                  <Field label="Reason" hint="Required, so there is a record of why" rule={ASSET_DISPOSE_RULES.reason}>
                    <Input {...nativeAttrs(ASSET_DISPOSE_RULES.reason)} placeholder="Compressor failed" className="w-full" />
                  </Field>
                </div>
                <ConfirmDestructive
                  tier="admin-pin"
                  label="Dispose this asset"
                  consequence="Disposes of this asset and posts the disposal. An administrator must approve with their own PIN."
                />
              </CheckedForm>
            </section>
          )}
        </section>
      </div>
      </DetailLayout>
    </Page>
  );
}

function Field({ label, hint, rule, children }: { label: string; hint?: string; rule?: FieldRule; children: React.ReactNode }) {
  const body = (
    <>      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{label}</span>
      {children}
      {hint && <span className="text-xs text-neutral-500 dark:text-neutral-400">{hint}</span>}
    
    </>
  );
  // T-440: a ruled field keeps its label and puts the live helper line OUTSIDE it (never part of the accessible name).
  if (!rule) return <label className="flex flex-col gap-1">{body}</label>;
  return (
    <div>
      <label className="flex flex-col gap-1">{body}</label>
      <FieldCheck rule={rule} />
    </div>
  );
}

function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
      <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">{note}</div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-neutral-500 dark:text-neutral-400">{k}</dt>
      <dd className="text-right">{v}</dd>
    </div>
  );
}

import { ASSET_CATEGORIES } from '@shareat/db';
import { formatMoney, money } from '@shareat/core/money';
import { toBusinessDate } from '@shareat/core/datetime';
import { requirePageAccess } from '../../../lib/page-access';
import { createAssetAction } from '../actions';
import { CATEGORY_LABEL, INTERVAL_LABEL, listActiveStores, readPolicyForDisplay } from '../lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm, FieldCheck } from '@/components/forms';
import { ASSET_CREATE_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { FlashBanner, Input, Select, Textarea } from '@/components/ui';

export const metadata = { title: 'Add asset — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
}

export default async function NewAssetPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/fixed-assets/new');
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;
  const stores = await listActiveStores(actor.orgId);
  const policy = await readPolicyForDisplay(actor.orgId);
  const today = toBusinessDate();

  return (
    <Page density="table">
      <div>
        <h1 className="text-2xl font-semibold">Add asset</h1>
        <PageDescription>
          Record something the business owns. <strong>This does not record the purchase</strong>: an
          asset bought through an expense is already on the books.
        </PageDescription>
      </div>

      <FlashBanner flash={sp} />

      <CheckedForm rules={ASSET_CREATE_RULES} action={createAssetAction} className="space-y-4">
        <input type="hidden" name="filterStore" value={sp.store ?? ''} />

        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="text-sm font-medium text-neutral-500 dark:text-neutral-400">
            What it is
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" hint="What somebody would call it when pointing at it" rule={ASSET_CREATE_RULES.name}>
              <Input
                {...nativeAttrs(ASSET_CREATE_RULES.name)}
                placeholder="Chest freezer — kitchen"
                className="w-full"
              />
            </Field>
            <Field label="Store" rule={ASSET_CREATE_RULES.storeId}>
              <Select {...nativeAttrs(ASSET_CREATE_RULES.storeId)} defaultValue={sp.store ?? ''} className="w-full">
                <option value="">Choose a store…</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Category" rule={ASSET_CREATE_RULES.category}>
              <Select {...nativeAttrs(ASSET_CREATE_RULES.category)} defaultValue="equipment" className="w-full">
                {ASSET_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABEL[c] ?? c}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Acquired on" rule={ASSET_CREATE_RULES.acquiredOn}>
              <Input type="date" {...nativeAttrs(ASSET_CREATE_RULES.acquiredOn)} defaultValue={today} className="w-full" />
            </Field>
          </div>
        </section>

        {/* ⭐ T-346 S2 (DEF-427), §3.6 / Amendment R4.6. An asset depreciates from the day it is IN
            SERVICE, not from acquisition — a store not yet open means the physical thing sits on
            the books at cost, depreciating nothing, until it opens. The default sends NO source at
            all: migration 0163's own fill trigger decides, at insert time, between 'store_opening'
            (store has no opening date yet, or opens after this acquisition) and 'acquired' (store
            already trading) — exactly what the label says, in one sentence, without this form ever
            re-deriving that rule itself. The other two are deliberate overrides.
            ⛔ A `<select>`, not radios — same reason the delivery/receiving screens picked one:
            a native radio/checkbox box is unresolvable-by-construction for the touch-target sweep
            (Ian's ruling §6.1, T-262), while a `<select>` sizes from its own classes exactly like
            this file's other pickers. */}
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="text-sm font-medium text-neutral-500 dark:text-neutral-400">
            When it goes into service
          </h2>
          <Field label="Goes into service" hint="When the store opens, or on the acquisition date if it already has. 'On the acquisition date' counts even if the store has not opened yet.">
            <Select name="inServiceMode" defaultValue="" className="w-full">
              <option value="">When the store opens</option>
              <option value="acquired">On the acquisition date</option>
              <option value="set">On a date I choose</option>
            </Select>
          </Field>
          <Field label="Date you set" hint="Used only when you choose a date above" rule={ASSET_CREATE_RULES.inServiceOn}>
            <Input type="date" {...nativeAttrs(ASSET_CREATE_RULES.inServiceOn)} className="w-full" />
          </Field>
        </section>

        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="text-sm font-medium text-neutral-500 dark:text-neutral-400">
            What it costs, and how long it lasts
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Cost" rule={ASSET_CREATE_RULES.cost}>
              <Input {...nativeAttrs(ASSET_CREATE_RULES.cost)} placeholder="0.00" className="w-full" />
            </Field>
            <Field
              label="Salvage value"
              hint={`Blank uses the policy default (${
                policy ? formatMoney(money(policy.defaultSalvageValue)) : '₱0.00'
              }). Must be below cost.`}
              rule={ASSET_CREATE_RULES.salvageValue}
            >
              <Input {...nativeAttrs(ASSET_CREATE_RULES.salvageValue)} placeholder="0.00" className="w-full" />
            </Field>
            {/* ⭐ MONTHS, and the field says so. v1 asked for months too, then divided by 12 to
                store years — so a 30-month life became 2.5 and carried a rounding nobody saw.
                Bible row 140 removed the conversion rather than refining it. */}
            <Field
              label="Useful life (months)"
              hint="Blank uses this category's default, then 24 months. How long until you would realistically replace it, not how long it could last."
              rule={ASSET_CREATE_RULES.usefulLifeMonths}
            >
              <input
                {...nativeAttrs(ASSET_CREATE_RULES.usefulLifeMonths)}
                placeholder="24"
                className="w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink"
              />
            </Field>
            <Field label="Depreciation interval" hint="How often it charges. Set once, here.">
              <Select name="interval" defaultValue="monthly" className="w-full">
                {(['monthly', 'quarterly', 'semiannual', 'annually'] as const).map((i) => (
                  <option key={i} value={i}>
                    {INTERVAL_LABEL[i]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Notes" hint="Why this life? A year from now this is what a reviewer wants.">
            <Textarea name="notes" rows={2} className="w-full" />
          </Field>
        </section>

        <div className="flex flex-wrap items-center gap-4">
          <SubmitButton variant="primary">
            Save
          </SubmitButton>
          <a
            href={`/fixed-assets?${sp.store ? `store=${sp.store}` : ''}`}
            className="text-sm underline hover:no-underline"
          >
            Cancel
          </a>
        </div>
      </CheckedForm>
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

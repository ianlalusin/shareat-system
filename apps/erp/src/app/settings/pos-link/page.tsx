import { Suspense, type ReactNode } from 'react';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import type { BusinessDate } from '@shareat/core/datetime';
import { humanDate } from '@shareat/domain/refusal-leaf';
import type { Actor } from '@shareat/auth';
import { storeListScope } from '../../../lib/store-scope';
import { withFlash, type FlashFields } from '../../../lib/flash';
import { typedFor, type TypedView } from '../../../lib/keep-typing';
import { POS_STORE_LIST_SENTENCES } from './store-list-reason';
import {
  createPaymentOptionAction,
  linkStoreToPosAction,
  saveV1ErpLinkAction,
  setPaymentOptionStatusAction,
  setTenderActiveAction,
  switchOnPaymentOptionAction,
  unlinkStoreFromPosAction,
  updatePaymentOptionAction,
  updateTenderAction,
} from './actions';
import { PAYMENT_OPTION_EDIT, POS_LINK_EDIT, TENDER_EDIT, V1_ERP_EDIT } from './typed-forms';
import {
  canUnlink,
  paymentOptionRows,
  posLinkRows,
  posMethodsFor,
  posStoreOptionsOutcome,
  storeTenderRows,
  tenderMapping,
  v1ErpLinkView,
  type PaymentOptionAdminRow,
  type PosLinkStoreRow,
  type StoreTenderRows,
  type TenderAdminRow,
  type V1ErpLinkView,
} from './lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { ChevronIcon } from '@/components/shell/icons';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { SETTINGS_POS_LINK_RULES, SETTINGS_PAYMENT_OPTION_RULES, SETTINGS_POS_UNLINK_RULES, SETTINGS_V1_ERP_LINK_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, Banner, ConfirmDestructive, DialogActions, Field, FlashBanner, FormGrid, FormModal, Input, Select, SignalTip, SwitchTrack, Table, Td, Th, NumTd, Textarea, EmptyNote } from '@/components/ui';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Old POS (v1) link — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  ok?: string;
  error?: string;
  store?: string;
}

/**
 * `/settings/pos-link`. T-375 S1 (bible row 270, DEF-586).
 *
 * A store's link row IS its switch: linked, its sales days are imported from POS and never typed; unlinked, it keeps
 * the typed path, labelled "Typed — store not linked to POS". Linking is the go-live act for a store, done by an
 * admin, store by store (`manage_chart_of_accounts`: where money is booked is not a manager's setting).
 *
 * The write refuses in words: a channel of another store, a channel whose money is not remitted daily, a POS store
 * already linked elsewhere, and a store that still has typed sales days that are not verified.
 */
export default async function PosLinkSettingsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams); // T-380: the banner arrives in the flash cookie, never the address
  // T-771 S2: the store cards follow the top bar (one store, or All stores). The payment options stay organisation-wide.
  const scope = await storeListScope('/settings/pos-link', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;
  const stores = storeId ? scope.stores.filter((s) => s.id === storeId) : scope.stores;
  // T-704 S4: the old POS store list starts now and is NOT awaited here; the parts that need it wait for it inside their own boundary.
  const optionsOutcome = posStoreOptionsOutcome();
  const [rows, mayUnlink, payOptions] = await Promise.all([posLinkRows(actor, stores), canUnlink(actor), paymentOptionRows(actor)]);
  const tenderRows = await Promise.all(rows.map((r) => storeTenderRows(actor, r.storeId)));

  // R7: feedback shows on the card of the store it is about; the top banner only when no card matches.
  const cardShowsFeedback = !!sp.store && rows.some((r) => r.storeId === sp.store);

  return (
    <Page
      density="table"
      title="Old POS (v1) link"
      description={
        <>
          Connects a store to its old POS (version 1): its daily sales are imported from there, and its setup can be
          copied into POS version 2. Stores that only use POS version 2 do not need this. A linked store&apos;s sales
          days come from POS and cannot be typed; a store that is not linked keeps typing them in.
        </>
      }
    >

      {!cardShowsFeedback && <FlashBanner flash={sp} />}

      <PaymentOptionsSection options={payOptions} flash={sp} actorId={actor.personId} />

      {rows.length === 0 && (
        <p className="text-sm text-neutral-500 dark:text-neutral-400">This organisation has no stores yet. Create one under Stores first.</p>
      )}

      {rows.map((r, i) => (
        <StoreCard
          key={r.storeId}
          actor={actor}
          row={r}
          optionsOutcome={optionsOutcome}
          canUnlink={mayUnlink}
          tenders={tenderRows[i]!}
          methods={posMethodsFor(r.link?.posStoreId ?? null)}
          payOptions={payOptions}
          feedback={sp.store === r.storeId ? { error: sp.error, ok: sp.ok } : null}
          flash={sp}
          actorId={actor.personId}
        />
      ))}

      {/* T-704 S4 c: last on the page, so its late arrival moves nothing a person may be about to tap (at the top it pushed every card down). */}
      <Suspense fallback={null}>
        <StoreListBanner outcome={optionsOutcome} />
      </Suspense>
    </Page>
  );
}

type PosStoreOutcome = Awaited<ReturnType<typeof posStoreOptionsOutcome>>;

/**
 * T-704 S4: what a part shows while an old-system read is still out. T-704 S4 c: each is the height of what replaces it in the common case,
 * so nothing below it moves. "field" = one labelled control (label line 20 + control, sized by measurement to the rows a Field takes: 80 with its margin), the picker; "section" = a heading and a record line (24 + 8 + 56).
 */
function PartSkeleton({ label, shape = 'bar' }: { label: string; shape?: 'bar' | 'field' | 'section' }) {
  if (shape === 'field') {
    // The same boxes a Field makes (wrapper, label, control), so the form grid gives it the same rows as the field it stands in for.
    return (
      <div role="status" aria-label={label} className="erp-form-field erp-fs-S">
        <span className="sr-only">{label}…</span>
        <label aria-hidden="true" className="block motion-safe:animate-pulse">
          <span className="erp-field-label block h-5 bg-surface-border" />
          <span className="erp-field-control block h-10 bg-surface-border" />
        </label>
      </div>
    );
  }
  const bars =
    shape === 'section' ? (
      <>
        <div className="h-6 w-full bg-surface-border" />
        <div className="h-14 w-full bg-surface-border" />
      </>
    ) : (
      <>
        <div className="h-3 w-full bg-surface-border" />
        <div className="h-5 w-full bg-surface-border" />
      </>
    );
  return (
    <div role="status" aria-label={label}>
      <span className="sr-only">{label}…</span>
      <div aria-hidden="true" className="space-y-2 motion-safe:animate-pulse">
        {bars}
      </div>
    </div>
  );
}

/** The warning when the old POS store list is not available; waits for that list inside its own boundary. */
async function StoreListBanner({ outcome }: { outcome: Promise<PosStoreOutcome> }) {
  const o = await outcome;
  if (o.options !== null) return null;
  return <Banner tone="warning">{POS_STORE_LIST_SENTENCES[o.reason ?? 'unreachable']}</Banner>;
}

/**
 * The old-POS-dependent fields of the link form wait for the store list inside their own boundary. The fields themselves are written by
 * the form (as the child function), so each control sits lexically inside its `<CheckedForm|EditableRecord rules>` and `<Field rule>` (t440-s2 G2).
 */
async function PosStoreFields({ outcome, children }: { outcome: Promise<PosStoreOutcome>; children: (options: PosStoreOutcome['options']) => ReactNode }) {
  return <>{children((await outcome).options)}</>;
}

/** T-704 S4: a linked store's old-ERP section; the Firestore read happens here, inside its own boundary. */
async function V1ErpPart({ actor, row, flash, actorId }: { actor: Actor; row: PosLinkStoreRow; flash: FlashFields; actorId: string }) {
  const v = await v1ErpLinkView(actor, row.storeId, row.link?.v1ErpStoreId ?? null);
  return <V1ErpSection storeId={row.storeId} storeName={row.storeName} v={v} flash={flash} actorId={actorId} />;
}

function StoreCard({
  actor,
  row,
  optionsOutcome,
  tenders,
  methods,
  payOptions,
  canUnlink,
  feedback,
  flash,
  actorId,
}: {
  actor: Actor;
  row: PosLinkStoreRow;
  /** T-704 S4: the old POS store list, still in flight; the form part waits for it. */
  optionsOutcome: Promise<PosStoreOutcome>;
  tenders: StoreTenderRows;
  /** T-704 S4: the old POS's payment methods for this store, still in flight. */
  methods: Promise<readonly string[] | null>;
  payOptions: readonly PaymentOptionAdminRow[];
  canUnlink: boolean;
  feedback: { error?: string; ok?: string } | null;
  /** T-389: the typed slot of the signed flash. `typedFor` picks the one record whose Save was refused. */
  flash: FlashFields;
  actorId: string;
}) {
  const link = row.link;
  return (
    <details
      id={`store-${row.storeId}`}
      open={feedback ? true : undefined}
      className="group scroll-mt-4 rounded-[20px] border border-surface-border bg-surface"
    >
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-2 px-4 py-2 [&::-webkit-details-marker]:hidden">
        <span className="font-medium">{row.storeName}</span>
        <span className="flex items-center gap-2">
          {link ? (
            <Badge tone="success" label={`Linked to ${link.posStoreName}`} />
          ) : (
            <Badge tone="warning" label="Not linked — sales are typed" />
          )}
          <ChevronIcon className="size-4 text-muted transition group-open:rotate-180" />
        </span>
      </summary>

      <div className="space-y-4 border-t border-surface-border px-4 py-4 text-sm">
        <h3 className="font-medium">Link to old POS</h3>
        {link ? (
          // A linked store's link is a saved record: locked until Edit (A0 L1).
          <EditableRecord
            action={linkStoreToPosAction}
            label={row.storeName}
            hidden={{ storeId: row.storeId, storeName: row.storeName }}
            typed={typedFor(flash, POS_LINK_EDIT, row.storeId, actorId)}
            rules={SETTINGS_POS_LINK_RULES}
          >
            <FormGrid>
            <Suspense fallback={<PartSkeleton label="Loading the old POS stores" shape="field" />}>
              <PosStoreFields outcome={optionsOutcome}>
                {(options) =>
                  options ? (
                    <>
                      <Field label="POS store" rule={SETTINGS_POS_LINK_RULES.posStoreId}>
                        <Select {...nativeAttrs(SETTINGS_POS_LINK_RULES.posStoreId)} defaultValue={link?.posStoreId ?? ''} className="mt-1 w-full">
                          <option value="" disabled>
                            Choose a POS store
                          </option>
                          {options.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.name || o.id}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      {/* Picker mode: the stored name is POS's own, taken from the list by the action. The box exists only so the one rule set holds in both modes. */}
                      <input type="hidden" name="posStoreName" value={link?.posStoreName ?? 'POS store'} />
                    </>
                  ) : (
                    <>
                      <Field label="POS store id" rule={SETTINGS_POS_LINK_RULES.posStoreId}>
                        <Input {...nativeAttrs(SETTINGS_POS_LINK_RULES.posStoreId)} defaultValue={link?.posStoreId ?? ''} className="mt-1 w-full" />
                      </Field>
                      <Field label="POS store name" rule={SETTINGS_POS_LINK_RULES.posStoreName}>
                        <Input {...nativeAttrs(SETTINGS_POS_LINK_RULES.posStoreName)} defaultValue={link?.posStoreName ?? ''} className="mt-1 w-full" />
                      </Field>
                    </>
                  )
                }
              </PosStoreFields>
            </Suspense>

            <Field
              label="Sales channel POS's sales land in"
              hint="Only channels whose money is remitted daily are offered: POS's sales are paid at the till."
              rule={SETTINGS_POS_LINK_RULES.salesChannelId}
            >
              <Select {...nativeAttrs(SETTINGS_POS_LINK_RULES.salesChannelId)} defaultValue={link?.salesChannelId ?? ''} className="mt-1 w-full">
                <option value="" disabled>
                  Choose a channel
                </option>
                {row.channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Tax type, as set in the POS store" rule={SETTINGS_POS_LINK_RULES.posTaxType}>
              <Select {...nativeAttrs(SETTINGS_POS_LINK_RULES.posTaxType)} defaultValue={link?.posTaxType ?? ''} className="mt-1 w-full">
                <option value="" disabled>
                  Choose a tax type
                </option>
                <option value="vat_inclusive">VAT inclusive</option>
                <option value="non_vat">Non-VAT</option>
                <option value="vat_exclusive">VAT exclusive (not importable yet)</option>
              </Select>
            </Field>

            <Field
              label="Last day on v1"
              hint="After this day, sales are no longer copied from or sent to the old POS. Leave empty while the store is still on v1."
              rule={SETTINGS_POS_LINK_RULES.v1LastDay}
            >
              <Input type="date" {...nativeAttrs(SETTINGS_POS_LINK_RULES.v1LastDay)} defaultValue={link?.v1LastDay ?? ''} className="w-full" />
            </Field>
            </FormGrid>
          </EditableRecord>
        ) : (
          // An unlinked store's link form is an add form: it ends in Save (A0 L4). T-448: it opens in a dialog.
          <div>
          <FormModal trigger="Link" triggerLabel="Link to old POS" title={`Link ${row.storeName} to the old POS`} size="md">
          <CheckedForm rules={SETTINGS_POS_LINK_RULES} action={linkStoreToPosAction} className="space-y-4">
            <input type="hidden" name="storeId" value={row.storeId} />
            <input type="hidden" name="storeName" value={row.storeName} />
            <FormGrid>
            <Suspense fallback={<PartSkeleton label="Loading the old POS stores" shape="field" />}>
              <PosStoreFields outcome={optionsOutcome}>
                {(options) =>
                  options ? (
                    <>
                      <Field label="POS store" rule={SETTINGS_POS_LINK_RULES.posStoreId}>
                        <Select {...nativeAttrs(SETTINGS_POS_LINK_RULES.posStoreId)} defaultValue={''} className="mt-1 w-full">
                          <option value="" disabled>
                            Choose a POS store
                          </option>
                          {options.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.name || o.id}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      {/* Picker mode: the stored name is POS's own, taken from the list by the action. The box exists only so the one rule set holds in both modes. */}
                      <input type="hidden" name="posStoreName" value={'POS store'} />
                    </>
                  ) : (
                    <>
                      <Field label="POS store id" rule={SETTINGS_POS_LINK_RULES.posStoreId}>
                        <Input {...nativeAttrs(SETTINGS_POS_LINK_RULES.posStoreId)} defaultValue={''} className="mt-1 w-full" />
                      </Field>
                      <Field label="POS store name" rule={SETTINGS_POS_LINK_RULES.posStoreName}>
                        <Input {...nativeAttrs(SETTINGS_POS_LINK_RULES.posStoreName)} defaultValue={''} className="mt-1 w-full" />
                      </Field>
                    </>
                  )
                }
              </PosStoreFields>
            </Suspense>

            <Field
              label="Sales channel POS's sales land in"
              hint="Only channels whose money is remitted daily are offered: POS's sales are paid at the till."
              rule={SETTINGS_POS_LINK_RULES.salesChannelId}
            >
              <Select {...nativeAttrs(SETTINGS_POS_LINK_RULES.salesChannelId)} defaultValue={''} className="mt-1 w-full">
                <option value="" disabled>
                  Choose a channel
                </option>
                {row.channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Tax type, as set in the POS store" rule={SETTINGS_POS_LINK_RULES.posTaxType}>
              <Select {...nativeAttrs(SETTINGS_POS_LINK_RULES.posTaxType)} defaultValue={''} className="mt-1 w-full">
                <option value="" disabled>
                  Choose a tax type
                </option>
                <option value="vat_inclusive">VAT inclusive</option>
                <option value="non_vat">Non-VAT</option>
                <option value="vat_exclusive">VAT exclusive (not importable yet)</option>
              </Select>
            </Field>
            </FormGrid>
            <DialogActions>
              <SubmitButton variant="primary">
                Save
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
          </FormModal>
          </div>
        )}

      {link && (
        <Suspense fallback={<PartSkeleton label="Loading the old ERP link" shape="section" />}>
          <V1ErpPart actor={actor} row={row} flash={flash} actorId={actorId} />
        </Suspense>
      )}

      {row.unlinked && !link && (
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          Unlinked on {formatBusinessDateTime(row.unlinked.at, { dateStyle: 'long' })} by {row.unlinked.byName ?? 'someone'}: {row.unlinked.reason}
        </p>
      )}

      {link && canUnlink && <UnlinkSection row={row} posStoreName={link.posStoreName} />}

      {/* Kept: t384-s1-pos-link-web W3b pins the ok sentence, with role=status, on the card. */}
      {feedback && <FlashBanner flash={flash} />}
      {feedback?.ok && <Banner tone="success">{feedback.ok}</Banner>}

      <TendersSection storeId={row.storeId} storeName={row.storeName} linked={!!link} t={tenders} methods={methods} options={payOptions} flash={flash} actorId={actorId} />
      </div>
    </details>
  );
}

/**
 * T-707: a linked store's v1 ERP settings - where its typed Grab/Foodpanda daily totals are read from (read-only) when its day is imported.
 * One record, one Edit, one Save. The v1 ERP store id comes first; once it is saved, a table lists that v1 store's platform channels, each with a
 * select of this store's platform channels (the likely match is pre-selected, but nothing is saved until Save). Same capability as the POS link.
 */
function V1ErpSection({ storeId, storeName, v, flash, actorId }: { storeId: string; storeName: string; v: V1ErpLinkView; flash: FlashFields; actorId: string }) {
  const nameOf = new Map(v.platformChannels.map((c) => [c.id, c.name]));
  const summary = [
    { label: 'v1 ERP store id', value: v.v1ErpStoreId ?? '' },
    // T-720: every old ERP channel, so an unsaved pick reads "Not picked" instead of being left out.
    ...v.rows.map((r) => ({ label: r.v1Name, value: r.saved ? (nameOf.get(r.saved) ?? 'A retired channel') : 'Not picked' })),
  ];
  const unsaved = v.v1ErpStoreId !== null && v.rows.some((r) => !r.saved);
  return (
    <div className="space-y-2">
      <h3 className="font-medium">Grab and Foodpanda totals from the old ERP</h3>
      {unsaved && <Banner tone="warning">Not pulling yet: open Edit and press Save to confirm the channels.</Banner>}
      <EditableRecord
        action={saveV1ErpLinkAction}
        label={`${storeName} old ERP link`}
        hidden={{ storeId, storeName, currentV1ErpStoreId: v.v1ErpStoreId ?? '' }}
        typed={typedFor(flash, V1_ERP_EDIT, storeId, actorId)}
        summary={summary}
        rules={SETTINGS_V1_ERP_LINK_RULES}
      >
        <FormGrid>
          <Field label="Old ERP store id" rule={SETTINGS_V1_ERP_LINK_RULES.v1ErpStoreId} hint="Copied from the old ERP. Leave it blank to stop pulling Grab and Foodpanda totals. Save it first, then its channels are listed here.">
            <Input {...nativeAttrs(SETTINGS_V1_ERP_LINK_RULES.v1ErpStoreId)} defaultValue={v.v1ErpStoreId ?? ''} autoComplete="off" className="w-full" />
          </Field>
        </FormGrid>
        {v.note && <p className="mt-2 text-xs text-neutral-600 dark:text-neutral-400">{v.note}</p>}
        {v.rows.length > 0 && (
          <Table label="Old ERP channels" card={{ title: 'Old ERP channel', subtitle: 'Channel here', keys: [] }}>
            <thead>
              <tr>
                <Th>Old ERP channel</Th>
                <Th>Channel here</Th>
              </tr>
            </thead>
            <tbody>
              {v.rows.map((r) => (
                <tr key={r.v1ChannelId}>
                  <Td className="font-medium">{r.v1Name}</Td>
                  <Td>
                    <input type="hidden" name="v1ChannelId" value={r.v1ChannelId} />
                    <Select name="salesChannelId" defaultValue={r.saved ?? r.suggested ?? ''} aria-label={`${r.v1Name} goes to`} className="w-full">
                      <option value="">Not pulled</option>
                      {v.platformChannels.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </Select>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </EditableRecord>
    </div>
  );
}

/**
 * T-382 R13: the guarded unlink, shown to a super admin on a LINKED store. When R3 would refuse (an imported day still
 * open or submitted) it shows that sentence instead of the form. The action and `unlinkStoreFromPos` authorize again.
 * Unlink is a command (A0 L5): it keeps its own verb.
 */
function UnlinkSection({ row, posStoreName }: { row: PosLinkStoreRow; posStoreName: string }) {
  const store = row.storeName;
  const blocked = row.unverifiedImportedDates;
  return (
    <div className="space-y-4 rounded border border-danger p-4 text-sm">
      <h3 className="font-medium">Unlink from POS</h3>
      {blocked.length > 0 ? (
        <p className="text-neutral-700 dark:text-neutral-300">
          {store} has imported sales days that aren&apos;t verified yet ({blocked.map((d) => humanDate(d as BusinessDate)).join(', ')}). Verify or
          withdraw them before unlinking it.
        </p>
      ) : (
        <CheckedForm rules={SETTINGS_POS_UNLINK_RULES} action={unlinkStoreFromPosAction} className="space-y-4">
          <input type="hidden" name="storeId" value={row.storeId} />
          <p className="text-neutral-700 dark:text-neutral-300">
            Unlinking {store} from POS store {posStoreName}: from the next sales day you type in, {store}&apos;s sales are typed, not imported. The{' '}
            {row.importedDays} days already imported from POS stay exactly as they are. They can&apos;t be edited, re-imported or corrected from POS. A
            manager can still withdraw an imported day and type it again. An admin can link the store again later.
          </p>
          <ConfirmDestructive
            tier="retype"
            label="Unlink store from POS"
            shortLabel="Unlink store"
            showLabel
            consequence="Unlinks this store from POS. Its sales days are typed from now on."
            expectedName={store}
            reason={{ rule: SETTINGS_POS_UNLINK_RULES.reason, label: `Why is ${store} being unlinked?` }}
          />
        </CheckedForm>
      )}
    </div>
  );
}

const POS_NAME_HINT =
  'Exactly what POS shows for this payment method. Leave it blank if POS has no matching method: this tender then answers to no POS method.';
const ACCOUNT_HINT =
  'The bank or e-wallet account this store is paid into. Two options may pay into the same account, for example QRPH and a card machine into one bank account.';

// T-631: the stored kind stays cash | wallet; people read "Cash" or "Paid to an account" (a card is paid to an account too).
const KIND_TEXT = { cash: 'Cash', wallet: 'Paid to an account' } as const;

function KindPill({ kind }: { kind: keyof typeof KIND_TEXT }) {
  return <Badge tone="closed" label={KIND_TEXT[kind]} />;
}

/**
 * T-629: the org's MASTER LIST of payment options, above the store cards. One list for every store (a store switches an option on in its own card below);
 * the option owns the name and the kind. Same page, same capability (`manage_chart_of_accounts`) as the store tenders, so no new route.
 */
function PaymentOptionsSection({ options, flash, actorId }: { options: readonly PaymentOptionAdminRow[]; flash: FlashFields; actorId: string }) {
  const active = options.filter((o) => o.status === 'active');
  const retired = options.filter((o) => o.status === 'retired');
  const usedAtAStore = active.filter((o) => o.storesOn > 0).length;
  return (
    <details id="payment-options" open className="group scroll-mt-4 rounded-[20px] border border-surface-border bg-surface">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-2 px-4 py-2 [&::-webkit-details-marker]:hidden">
        <span className="font-medium">
          Payment options (all stores)
          <SignalTip kind="note" label="Payment options">
            <span className="block">One list for the whole company, so &quot;GCash&quot; is the same payment option at every store.</span>
            <span className="block">Each store switches the ones it takes below, in its own card.</span>
          </SignalTip>
        </span>
        <span className="flex items-center gap-2">
          <Badge tone="success" label={`${usedAtAStore} of ${active.length} used at a store`} />
          <ChevronIcon className="size-4 text-muted transition group-open:rotate-180" />
        </span>
      </summary>
      <div className="space-y-4 border-t border-surface-border px-4 py-4 text-sm">
        <div className="flex flex-wrap items-center justify-end gap-4">
          <FormModal trigger="+ Payment option" triggerLabel="Payment option (add one)" title="Add a payment option" size="md">
            <CheckedForm rules={SETTINGS_PAYMENT_OPTION_RULES} action={createPaymentOptionAction} autoComplete="off" className="space-y-4">
              <FormGrid>
                <Field label="Name" rule={SETTINGS_PAYMENT_OPTION_RULES.name}>
                  <Input {...nativeAttrs(SETTINGS_PAYMENT_OPTION_RULES.name)} placeholder="e.g. Maya" autoComplete="off" className="mt-1 w-full" />
                </Field>
                <Field label="Type" hint="Cash is money in the till (a store may also keep a second cash option, such as Collected). Paid to an account goes into a bank or e-wallet account, cards included." rule={SETTINGS_PAYMENT_OPTION_RULES.kind}>
                  <Select {...nativeAttrs(SETTINGS_PAYMENT_OPTION_RULES.kind)} defaultValue="" className="mt-1 w-full">
                    <option value="">Choose a type</option>
                    <option value="cash">Cash (money in the till)</option>
                    <option value="wallet">Paid to an account (e-wallet, bank, card)</option>
                  </Select>
                </Field>
              </FormGrid>
              <DialogActions>
                <SubmitButton variant="primary">
                  Save
                </SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
        </div>

        {active.length === 0 && <EmptyNote>No payment options yet.</EmptyNote>}

        {active.length > 0 && (
          <Table label="Payment options" card={{ title: 'Payment option', subtitle: 'Type', keys: ['Stores using'] }}>
            <thead>
              <tr>
                <Th>Payment option</Th>
                <Th>Type</Th>
                <Th numeric>Stores using</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {active.map((o) => (
                <tr key={o.id}>
                  <Td className="font-medium">{o.name}</Td>
                  <Td>
                    <KindPill kind={o.kind} />
                  </Td>
                  <NumTd className={o.storesOn > 0 ? undefined : 'text-muted'}>{o.storesOn > 0 ? o.storesOn : 'Not used yet'}</NumTd>
                  <Td className="text-right whitespace-nowrap">
                    <div data-card-ignore className="flex items-center justify-end">
                      <EditableRecord
                        quiet
                        action={updatePaymentOptionAction}
                        label={o.name}
                        hidden={{ paymentOptionId: o.id }}
                        typed={typedFor(flash, PAYMENT_OPTION_EDIT, o.id, actorId)}
                        rules={SETTINGS_PAYMENT_OPTION_RULES}
                        extra={
                          <form action={setPaymentOptionStatusAction} className="mt-2">
                            <input type="hidden" name="paymentOptionId" value={o.id} />
                            <input type="hidden" name="status" value="retired" />
                            <ConfirmDestructive
                              tier="confirm"
                              quiet
                              label="Retire payment option"
                              shortLabel="Retire"
                              consequence={
                                o.storesOn > 0
                                  ? `${o.name} is switched on at ${o.storesOn} ${o.storesOn === 1 ? 'store' : 'stores'}: switch it off there first, or this is refused.`
                                  : `${o.name} can no longer be switched on at a store. You can bring it back later.`
                              }
                            />
                          </form>
                        }
                      >
                        <FormGrid>
                          <Field label="Name" rule={SETTINGS_PAYMENT_OPTION_RULES.name}>
                            <Input {...nativeAttrs(SETTINGS_PAYMENT_OPTION_RULES.name)} defaultValue={o.name} autoComplete="off" className="mt-1 w-full" />
                          </Field>
                          {o.storesTotal > 0 ? (
                            <>
                              <input type="hidden" name="kind" value={o.kind} />
                              <p className="text-xs text-neutral-500 dark:text-neutral-400">A store uses this option, so it stays {KIND_TEXT[o.kind].toLowerCase()}.</p>
                            </>
                          ) : (
                            <Field label="Type" rule={SETTINGS_PAYMENT_OPTION_RULES.kind}>
                              <Select {...nativeAttrs(SETTINGS_PAYMENT_OPTION_RULES.kind)} defaultValue={o.kind} className="mt-1 w-full">
                                <option value="cash">Cash (money in the till)</option>
                                <option value="wallet">Paid to an account (e-wallet, bank, card)</option>
                              </Select>
                            </Field>
                          )}
                        </FormGrid>
                      </EditableRecord>
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}

        {retired.length > 0 && (
          <details className="rounded border border-neutral-200 p-4 dark:border-neutral-800">
            <summary className="cursor-pointer py-1 text-neutral-700 dark:text-neutral-300">Retired payment options ({retired.length})</summary>
            <div className="mt-4 space-y-2">
              {retired.map((o) => (
                <form key={o.id} action={setPaymentOptionStatusAction} className="flex flex-wrap items-center gap-4 opacity-70">
                  <input type="hidden" name="paymentOptionId" value={o.id} />
                  <input type="hidden" name="status" value="active" />
                  <span>
                    {o.name} ({KIND_TEXT[o.kind].toLowerCase()})
                  </span>
                  <SubmitButton variant="secondary">
                    Restore
                  </SubmitButton>
                </form>
              ))}
            </div>
          </details>
        )}
      </div>
    </details>
  );
}

/**
 * T-629: a store's side of the master list. Every ACTIVE payment option is a row: ON (its tender, with the store's money account and POS name, editable,
 * and a switch-off) or OFF (a Switch on button that asks for the money account when the option is a wallet).
 */
function TendersSection({
  storeId,
  storeName,
  linked,
  t,
  methods,
  options,
  flash,
  actorId,
}: {
  storeId: string;
  storeName: string;
  linked: boolean;
  t: StoreTenderRows;
  methods: Promise<readonly string[] | null>;
  options: readonly PaymentOptionAdminRow[];
  flash: FlashFields;
  actorId: string;
}) {
  const rows = options
    .filter((o) => o.status === 'active')
    .map((o) => ({ option: o, tender: t.tenders.find((x) => x.paymentOptionId === o.id) }));
  return (
    <div className="space-y-4 border-t border-neutral-200 pt-4 text-sm dark:border-neutral-800">
      <h3 className="font-medium">Payment options at this store</h3>

      {t.accounts.length === 0 && (
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          {storeName} has no bank or e-wallet account yet. Add one under{' '}
          <a href="/money-accounts" className={NAV_LINK}>
            Money accounts
          </a>{' '}
          first. An option paid to an account can&apos;t be switched on without one.
        </p>
      )}

      <Suspense fallback={<PartSkeleton label="Loading POS's payment methods" />}>
        <PosMethodsMapping storeName={storeName} linked={linked} t={t} methods={methods} />
      </Suspense>

      {rows.length === 0 && <EmptyNote>No payment options yet. Add them in the list above.</EmptyNote>}

      {rows.length > 0 && (
        <Table label={`Payment options at ${storeName}`} card={{ title: 'Payment option', subtitle: 'Type', keys: ['Status'] }}>
          <thead>
            <tr>
              <Th>Payment option</Th>
              <Th>Type</Th>
              <Th>Status</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ option, tender }) => (
              <tr key={option.id}>
                <Td className="font-medium">{option.name}</Td>
                <Td>
                  <KindPill kind={option.kind} />
                </Td>
                <Td>
                  {tender?.isActive ? (
                    <>
                      <Badge tone="success" label="On" />
                      {tender.kind === 'wallet' && <span className="mt-1 block text-xs text-muted">{tender.moneyAccountName ?? 'No account'}</span>}
                    </>
                  ) : (
                    <span className="text-muted">Off</span>
                  )}
                </Td>
                <Td className="text-right whitespace-nowrap">
                  <div data-card-ignore className="flex items-center justify-end">
                    {tender?.isActive ? (
                      <TenderRecord key={`${tender.id}:${tender.version}`} storeId={storeId} x={tender} t={t} typed={typedFor(flash, TENDER_EDIT, tender.id, actorId)} />
                    ) : (
                      <SwitchOnForm
                        storeId={storeId}
                        storeName={storeName}
                        option={option}
                        accounts={t.accounts}
                        defaultAccountId={tender?.moneyAccountId ?? ''}
                        defaultAlias={tender?.posV1Alias ?? ''}
                      />
                    )}
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

/**
 * T-704 S4: how the old POS's payment methods land. The methods come from the old POS over HTTP, so this part waits for them inside its own boundary;
 * the rest of the store's tenders (database only) are already on the page.
 */
async function PosMethodsMapping({
  storeName,
  linked,
  t,
  methods: methodsPromise,
}: {
  storeName: string;
  linked: boolean;
  t: StoreTenderRows;
  methods: Promise<readonly string[] | null>;
}) {
  const methods = await methodsPromise;
  const mapping = tenderMapping(methods, t.tenders, t.accounts);
  return (
    <div className="space-y-2">
      <h4 className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
        How POS&apos;s payment methods land
        <SignalTip kind="note" label="How POS's payment methods land">
          <span className="block">Make each tender&apos;s POS name exactly what POS shows.</span>
        </SignalTip>
      </h4>
      {!linked && (
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          POS&apos;s payment methods are listed here once {storeName} is linked.
        </p>
      )}
      {linked && methods === null && (
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          POS&apos;s payment methods can&apos;t be listed right now (POS isn&apos;t connected), so unmapped methods aren&apos;t shown.
        </p>
      )}
      {mapping.length > 0 && (
        <div className="relative overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-neutral-200 text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
                <th className="py-1 pr-4 font-medium">POS method</th>
                <th className="py-1 pr-4 font-medium">Tender</th>
                <th className="py-1 pr-4 font-medium">Kind</th>
                <th className="py-1 pr-4 font-medium">Money account</th>
                <th className="py-1 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {mapping.map((m, i) => (
                <tr key={`${m.posMethod ?? ''}:${m.tenderId ?? ''}:${i}`} className="border-b border-neutral-100 dark:border-neutral-900">
                  <td className="py-1 pr-4">{m.posMethod ?? '—'}</td>
                  <td className="py-1 pr-4">{m.tenderName ?? '—'}</td>
                  <td className="py-1 pr-4">{m.kind === 'cash' || m.kind === 'wallet' ? KIND_TEXT[m.kind] : '—'}</td>
                  <td className="py-1 pr-4">{m.moneyAccountName ?? '—'}</td>
                  <td className={m.status === 'mapped' ? 'py-1' : 'py-1 text-warning-ink'}>{m.statusText}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * One switched-on payment option at this store: a locked EditableRecord (A0). Its name and kind are the option's (shown, never edited here); the store edits its money
 * account (a wallet's) and its POS name. Switch off is its `extra`, shown only while editing. After a refused Save (`typed`), the record reopens in edit mode with the
 * user's typing (DEF-617, T-389). The fields below always draw the STORED values; the browser applies the typing, so Cancel restores what is saved.
 */
function TenderRecord({ storeId, x, t, typed }: { storeId: string; x: TenderAdminRow; t: StoreTenderRows; typed: TypedView | null }) {
  return (
    <EditableRecord
      action={updateTenderAction}
      label={x.name}
      hidden={{ storeId, tenderId: x.id, version: x.version }}
      typed={typed}
      quiet
      extra={
        <form action={setTenderActiveAction} className="mt-2">
          <input type="hidden" name="storeId" value={storeId} />
          <input type="hidden" name="tenderId" value={x.id} />
          <input type="hidden" name="version" value={x.version} />
          <input type="hidden" name="isActive" value="false" />
          <ConfirmDestructive
            tier="retype"
            label="Switch off payment option"
            shortLabel="Switch off"
            showLabel
            consequence="Switches this payment option off at this store. Receipts already taken with it stay as they are."
            expectedName={x.name}
            toggle={{ name: `${x.name} is on`, face: <><SwitchTrack on /><span className="text-xs font-semibold">On</span></>, className: 'inline-flex min-h-11 items-center gap-2 rounded-full !px-0' }}
          />
        </form>
      }
    >
      <FormGrid>
        {x.kind === 'wallet' && (
          <Field label="Money account" hint={ACCOUNT_HINT}>
            <Select name="moneyAccountId" defaultValue={x.moneyAccountId ?? ''} className="mt-1 w-full">
              {x.moneyAccountId && !t.accounts.some((a) => a.id === x.moneyAccountId) && (
                <option value={x.moneyAccountId}>{x.moneyAccountName ?? 'Retired account'}</option>
              )}
              {t.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="POS name" hint={POS_NAME_HINT}>
          <Input name="posV1Alias" defaultValue={x.posV1Alias ?? ''} autoComplete="off" className="mt-1 w-full" />
        </Field>
      </FormGrid>
    </EditableRecord>
  );
}

/**
 * T-629: the dialog that switches an OFF payment option on. A wallet asks for the store's money account; a cash option asks only for the POS name.
 * A wallet with no account chosen is refused by the domain in words (it lands on the store card). It is an add form, so it ends in Save (A0 L4). The defaults carry what a switched-off tender kept (its account and POS name), so switching back on is one click.
 */
function SwitchOnForm({
  storeId,
  storeName,
  option,
  accounts,
  defaultAccountId,
  defaultAlias,
}: {
  storeId: string;
  storeName: string;
  option: PaymentOptionAdminRow;
  accounts: readonly { id: string; name: string }[];
  defaultAccountId: string;
  defaultAlias: string;
}) {
  const fields = (
    <>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="paymentOptionId" value={option.id} />
      <FormGrid>
        {option.kind === 'wallet' && (
          <Field label="Money account" hint={ACCOUNT_HINT}>
            <Select name="moneyAccountId" defaultValue={defaultAccountId} className="mt-1 w-full">
              <option value="" disabled>
                Choose the account it pays into
              </option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="POS name" hint={POS_NAME_HINT}>
          <Input name="posV1Alias" defaultValue={defaultAlias} autoComplete="off" className="mt-1 w-full" />
        </Field>
      </FormGrid>
    </>
  );
  return (
    <FormModal
      trigger={
        <>
          <SwitchTrack on={false} />
          <span className="text-xs font-semibold">Off</span>
        </>
      }
      triggerVariant="ghost"
      triggerIcon={null}
      triggerClassName="!min-h-11 !gap-2 !rounded-full !px-0"
      triggerAttrs={{ role: 'switch', 'aria-checked': false }}
      triggerLabel={`Switch on ${option.name}`}
      title={`Switch on ${option.name} — ${storeName}`} size="md">
      <form action={switchOnPaymentOptionAction} autoComplete="off" className="space-y-4">
        {fields}
        <DialogActions>
          <SubmitButton variant="primary">
            Save
          </SubmitButton>
        </DialogActions>
      </form>
    </FormModal>
  );
}

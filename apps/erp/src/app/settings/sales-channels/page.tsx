import { requirePageAccess } from '../../../lib/page-access';
import { listStores } from '../../expenses/lib';
import { viewingStoreId } from '../../../lib/viewing-store';
import {
  createSalesChannelAction,
  moveChannelReceivableAction,
  setPlatformCodeAction,
  setSalesChannelActiveAction,
  updateSalesChannelAction,
} from './actions';
import { canEditPlatformCode, canMoveChannelReceivable, channelsForStore, moneyAccountNames, receivableOptions, type SalesChannelAdminRow } from './lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { SETTINGS_PLATFORM_CODE_RULES, SETTINGS_SALES_CHANNEL_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { Badge, Banner, ConfirmDestructive, DataTable, DialogActions, EmptyState, Field, FlashBanner, FormGrid, FormModal, Input, RowActions, Select } from '@/components/ui';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import { SALES_CHANNEL_EDIT } from './typed-forms';
import { accountLabel } from '@/lib/account-label';
import { PLATFORM_RECEIVABLE_CODE, platformReceivableOptions } from '@shareat/domain';
import { compare, formatMoney, money, negate, ZERO } from '@shareat/core/money';

/** What a channel still holds off the channel receivable, in words; never a negative peso amount. */
function remainingText(net: string): string {
  const m = money(net);
  if (compare(m, ZERO) < 0) return `${formatMoney(negate(m))} in its favour`;
  return compare(m, ZERO) === 0 ? 'A balance' : `The remaining ${formatMoney(m)}`;
}

export const metadata = { title: 'Sales channels (walk-in, Grab, Foodpanda) — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  ok?: string;
  error?: string;
}

type Typed = Parameters<typeof typedFor>[0];

const DESCRIPTION = (
  <>
    How this store sells: walk-in, and each delivery platform. A channel decides{' '}
    <strong>whether its money reaches the till on the day</strong> or is owed to us until the
    platform pays out, and <strong>whether a wasted order gets reviewed</strong> or is decided on
    the spot. Every channel belongs to a store; add stores under{' '}
    <a href="/admin/stores" className="underline">
      Stores
    </a>
    .
  </>
);

/** What a delivery platform calls the code on its statements, in the words the person sees. */
const CODE_LABEL = { foodpanda: 'Foodpanda store code', grab: 'Grab store ID' } as const;
const PLATFORM_NAME = { foodpanda: 'Foodpanda', grab: 'Grab' } as const;

/**
 * `/settings/sales-channels`. T-230 — **DEF-207's remedy**, and bible §13 row 180's surface.
 *
 * ⭐ **Why this is its own route and not a panel on `/admin/stores/[id]`.** Channels are
 * `manage_store_settings`: store-scoped, and a **manager holds it**. The store detail page is
 * `manage_stores` (admin only) and early-returns for a manager with a refusal card. An editor
 * embedded there would be invisible to exactly the role that holds the capability. That page links
 * *here* from its failing readiness row instead, the way it already links `signIn` to `/staff`.
 *
 * ⭐ **DEF-207, in one sentence:** `sales_channels` had no production writer of any kind, while
 * `storeReadiness`'s `salesChannel` check is **blocking** — so a store created through
 * `/admin/stores` was permanently not-ready, its own panel said so, and there was no remedy.
 *
 * ⚠️ **Two fields are shown and not editable, and the reasons differ.** The payout wallet already
 * has a gated writer with its own screen (`setChannelPayoutDestination` on `/channel-settlements`)
 * and a second writer would be a second validation that drifts. The tax treatment has exactly one
 * supported value: no `1270` creditable-withholding asset is seeded, deliberately, and bible §13
 * row 75 makes the credit unrealisable. Showing them with the reason is what "handle it honestly"
 * means for a field this screen must not own.
 *
 * ⛔ **No delete, and never one.** Three tables reference a channel with `on delete restrict`. v1
 * shipped a hard delete beside its own `isActive` flag — *"This will permanently remove the sales
 * channel… This cannot be undone"* — which is the implementation this corrects while keeping the
 * capability (§1.2's four verbs).
 *
 * ⭐ **T-592: a list of records, and ONE store code, only where it belongs.** Each active channel is
 * a full-width band (name, where the money goes, store code, actions). A daily channel has no store
 * code at all (the database refuses one); a settle-later channel asks for it directly, with no
 * platform dropdown. The settlement wiring and bank-names forms are gone from this page (T-592 R4,
 * ruled by Ian 17 Nov 2026); their database data and domain functions stay.
 */
export default async function SalesChannelsSettingsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/settings/sales-channels');
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;
  const stores = await listStores(actor.orgId);
  const storeId = await viewingStoreId(sp.store, stores); // T-711: ?store= or the top bar's store

  if (!storeId) {
    return (
      <Page density="table" className="space-y-4" title="Sales channels (walk-in, Grab, Foodpanda)" description={DESCRIPTION}>
        <EmptyState illustration="magnifier" title="No stores yet" body="Create a store under Stores first. Every channel belongs to a store." />
      </Page>
    );
  }

  const moveRequestId = crypto.randomUUID(); // T-606 S4: minted per render, so a second press of "Move to Channel receivable" is a no-op
  const [channels, accounts, walletNames, canSetPlatformCode, canMoveReceivable] = await Promise.all([
    channelsForStore(actor, storeId),
    receivableOptions(actor),
    moneyAccountNames(actor),
    // T-511 S2b: admin only, at THIS store. Presentation: the domain function is the gate.
    canEditPlatformCode(actor, storeId),
    canMoveChannelReceivable(actor),
  ]);

  const active = channels.filter((c) => c.isActive);
  const retired = channels.filter((c) => !c.isActive);

  return (
    <Page
      density="table"
      title="Sales channels (walk-in, Grab, Foodpanda)"
      description={DESCRIPTION}
      actions={
        <FormModal trigger="Add channel" triggerIcon={null} title="Add a channel" size="md">
          <CheckedForm rules={SETTINGS_SALES_CHANNEL_RULES} action={createSalesChannelAction} className="space-y-4 text-sm">
            <input type="hidden" name="storeId" value={storeId} />
            <ChannelFields
              accounts={accounts}
              nameField={
                <Field label={<span className="text-neutral-600 dark:text-neutral-400">Channel name</span>} rule={SETTINGS_SALES_CHANNEL_RULES.name}>
                  <Input
                    {...nativeAttrs(SETTINGS_SALES_CHANNEL_RULES.name)}
                    defaultValue=""
                    placeholder="Walk-in, Foodpanda, GrabFood…"
                    className="mt-1 w-full"
                  />
                </Field>
              }
            />
            <DialogActions>
              <SubmitButton variant="primary">
                Save
              </SubmitButton>
            </DialogActions>
          </CheckedForm>
        </FormModal>
      }
    >
      <FlashBanner flash={sp} />

      {active.length === 0 && (
        <Banner tone="warning">
          <strong>This store has no active sales channel, so it cannot trade.</strong> A sales day
          has nowhere to land without one. Add the first with Add channel. For most stores that is a
          walk-in channel whose money reaches the till.
        </Banner>
      )}

      <div className="space-y-4">
        <DataTable
          label="Sales channels"
          rows={active}
          rowKey={(c) => c.id}
          emptyWords="No active channel at this store yet."
          noun="channels"
          columns={[
            { key: 'name', header: 'Channel', cell: (c) => <span className="break-words font-medium">{c.name}</span> },
            { key: 'money', header: 'Where the money goes', phoneClass: 'max-md:before:hidden', cell: (c) => <MoneyCell channel={c} storeId={storeId} accounts={accounts} walletNames={walletNames} canSetPlatformCode={canSetPlatformCode} canMoveReceivable={canMoveReceivable} moveRequestId={moveRequestId} /> },
            { key: 'wastage', header: 'When an order is wasted or refunded', filter: 'values', phoneClass: 'max-md:before:hidden', cell: (c) => <Badge tone="closed" label={c.wastageTypeMode === 'tracked' ? 'Wastage reviewed' : 'Wastage decided on the spot'} /> },
            { key: 'status', header: 'Status', phoneRight: true, cell: () => <Badge tone="success" label="Active" /> },
            {
              key: 'actions',
              header: 'Actions',
              phoneBare: true,
              cell: (c) => (
                <div className="md:flex md:items-center md:gap-2 md:whitespace-nowrap">
                <RowActions
                  controls={[
                    {
                      key: 'edit',
                      node: (
                        <EditableRecord
                          action={updateSalesChannelAction}
                          label={c.name}
                          editText="Edit channel"
                          hidden={{ storeId, channelId: c.id }}
                          typed={typedFor(sp, SALES_CHANNEL_EDIT, c.id, actor.personId)}
                          rules={SETTINGS_SALES_CHANNEL_RULES}
                        >
                          <ChannelFields
                            accounts={accounts}
                            channel={c}
                            nameField={
                              <Field label={<span className="text-neutral-600 dark:text-neutral-400">Channel name</span>} rule={SETTINGS_SALES_CHANNEL_RULES.name}>
                                <Input
                                  {...nativeAttrs(SETTINGS_SALES_CHANNEL_RULES.name)}
                                  defaultValue={c.name}
                                  placeholder="Walk-in, Foodpanda, GrabFood…"
                                  className="mt-1 w-full"
                                />
                              </Field>
                            }
                          />
                        </EditableRecord>
                      ),
                    },
                  ]}
                  moreOnLaptop
                  more={{
                    name: c.name,
                    items: [
                      {
                        key: 'retire',
                        node: (
                          <form action={setSalesChannelActiveAction} className="min-w-0 max-w-full">
                            <input type="hidden" name="storeId" value={storeId} />
                            <input type="hidden" name="channelId" value={c.id} />
                            <input type="hidden" name="name" value={c.name} />
                            <input type="hidden" name="isActive" value="false" />
                            <ConfirmDestructive
                              tier="confirm"
                              quiet
                              label="Retire this channel"
                              shortLabel="Retire"
                              consequence="It stays on everything already recorded, and anything still open against it can still be resolved. You can bring it back later."
                            />
                          </form>
                        ),
                      },
                    ],
                  }}
                />
                </div>
              ),
            },
          ]}
        />

        {retired.length > 0 && (
          <section className="space-y-4">
            <h2 className="font-medium">Retired</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Not offered on new sales days. Still shown on everything already recorded. A channel is
              retired, never deleted.
            </p>
            <ul className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
              {retired.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-4 px-4 py-2 text-sm">
                  <div className="min-w-0">
                    <span className="font-medium">{c.name}</span>{' '}
                    <span className="text-neutral-600 dark:text-neutral-400">
                      · {c.isRemittedDaily ? 'reached the till' : `settled to ${accountLabel(c.receivableAccountCode)}`}
                    </span>
                  </div>
                  <form action={setSalesChannelActiveAction}>
                    <input type="hidden" name="storeId" value={storeId} />
                    <input type="hidden" name="channelId" value={c.id} />
                    <input type="hidden" name="name" value={c.name} />
                    <input type="hidden" name="isActive" value="true" />
                    <SubmitButton variant="secondary">
                      Reactivate
                    </SubmitButton>
                  </form>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="text-xs text-neutral-600 dark:text-neutral-400">
          Where a platform&apos;s payout lands is set on{' '}
          <a href="/channel-settlements" className="underline">
            Channel settlements
          </a>
          , next to the settlement it is used for. Withholding tax is booked as an expense on every channel.
        </p>
      </div>
    </Page>
  );
}

/**
 * One active channel's "where the money goes" cell: one short line (and the way it settles as a badge); everything else - the receivable account, the move
 * to Channel receivable, the payout wallet and the store code - sits under "Settlement details" so a row stays one line tall.
 */
function MoneyCell({
  channel,
  storeId,
  accounts,
  walletNames,
  canSetPlatformCode,
  canMoveReceivable,
  moveRequestId,
}: {
  channel: SalesChannelAdminRow;
  storeId: string;
  accounts: { code: string; name: string }[];
  walletNames: Map<string, string>;
  canSetPlatformCode: boolean;
  canMoveReceivable: boolean;
  moveRequestId: string;
}) {
  const wallet = channel.destinationMoneyAccountId ? walletNames.get(channel.destinationMoneyAccountId) : null;
  const receivable = accounts.find((a) => a.code === channel.receivableAccountCode);
  const settlesLater = !channel.isRemittedDaily;
  // T-618 DEF-928: only a delivery platform (or a channel on the channel receivable, waiting to be told which platform) gets the platform wording and the store-code picker.
  // A wholesale buyer or branch on its own receivable is owed to us like any customer.
  const platformish = channel.platform !== null || channel.receivableAccountCode === PLATFORM_RECEIVABLE_CODE;
  if (!settlesLater) {
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <Badge tone="success" label="Reaches the till" />
        <span className="min-w-0 text-muted md:text-ink" data-money-sentence>Reaches the till on the day, like cash and cards.</span>
      </div>
    );
  }
  return (
    <div className="min-w-0 space-y-1 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Badge tone="info" label="Settles later" />
        <span className="min-w-0 text-muted md:text-ink" data-money-sentence>{platformish ? 'Owed by the platform until it pays out.' : 'Owed to us until it is settled.'}</span>
      </div>
      <details className="text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-muted md:min-h-8">Settlement details</summary>
        <div className="space-y-2 pb-2">
          <p>Receivable account: <strong>{receivable ? `${receivable.code} · ${receivable.name}` : (channel.receivableAccountCode ?? 'not set')}</strong>.</p>
          {channel.platform && channel.receivableAccountCode !== PLATFORM_RECEIVABLE_CODE && (
            <p className="text-neutral-600 dark:text-neutral-400">
              A delivery platform&apos;s sales must go to {PLATFORM_RECEIVABLE_CODE}, which payouts and platform files read. This channel uses {channel.receivableAccountCode ?? 'no account'}.
              {canMoveReceivable ? ' Move it, with whatever is owed on it, to Channel receivable.' : ' An admin can move it to Channel receivable.'}
            </p>
          )}
          {channel.platform && channel.receivableAccountCode === PLATFORM_RECEIVABLE_CODE && channel.offAccountBalance !== null && (
            <p className="text-neutral-600 dark:text-neutral-400">
              {remainingText(channel.offAccountBalance)} is still on another account, so approving a platform file or booking a charge is blocked.
              {canMoveReceivable ? ' Move it to Channel receivable.' : ' An admin can move it to Channel receivable.'}
            </p>
          )}
          {channel.platform && (channel.receivableAccountCode !== PLATFORM_RECEIVABLE_CODE || channel.offAccountBalance !== null) && canMoveReceivable && (
            <form action={moveChannelReceivableAction} className="pt-1">
              <input type="hidden" name="storeId" value={storeId} />
              <input type="hidden" name="channelId" value={channel.id} />
              <input type="hidden" name="requestId" value={moveRequestId} />
              <SubmitButton variant="secondary" icon={null} title="Move to Channel receivable" aria-label="Move to Channel receivable">Move</SubmitButton>
            </form>
          )}
          <p className="text-neutral-600 dark:text-neutral-400">
            Payout wallet:{' '}
            {wallet ? (
              <strong>{wallet}</strong>
            ) : (
              <>
                <strong className="text-warning-ink">not set</strong>. A settlement cannot be recorded until it is
              </>
            )}
            .{' '}
            <a href="/channel-settlements" className="underline">
              Set it on Channel settlements
            </a>
            .
          </p>
          {canSetPlatformCode && channel.platform ? (
            <StoreCodeForm channel={channel} storeId={storeId} inline />
          ) : platformish ? (
            <StoreCodeSummary channel={channel} canSetPlatformCode={canSetPlatformCode} />
          ) : null}
          {platformish && canSetPlatformCode && !channel.platform && <StoreCodeForm channel={channel} storeId={storeId} />}
        </div>
      </details>
    </div>
  );
}

/** What is saved: the code, or a plain line saying what is missing and what that costs. Everyone sees this; only an admin gets the form. */
function StoreCodeSummary({ channel, canSetPlatformCode }: { channel: SalesChannelAdminRow; canSetPlatformCode: boolean }) {
  const platform = channel.platform;
  return (
    <div className="min-w-0 space-y-1 text-sm">
      <ZoneLabel>{platform ? CODE_LABEL[platform] : 'Store code'}</ZoneLabel>
      {channel.platformStoreCode ? (
        <p className="break-all font-medium">Store code: {channel.platformStoreCode}</p>
      ) : (
        <p className="text-warning-ink">
          Not set — payout files cannot be matched to this channel until it is.
          {!canSetPlatformCode && ' An admin sets it.'}
        </p>
      )}
    </div>
  );
}

/**
 * T-511 S2b / T-592: the admin-only store-code form, its own form so the shared edit form (which a manager posts) carries no
 * platform field. With the platform known it is one box and a hidden platform; with none it is two radio rows and the box
 * (a radio pair, not a dropdown: two visible choices and no hidden "None"). A blank box with the platform known clears both.
 * Renders inline in the band's third zone when the platform is known, and below the band only when it is not (the radio case).
 */
function StoreCodeForm({ channel, storeId, inline }: { channel: SalesChannelAdminRow; storeId: string; inline?: boolean }) {
  const platform = channel.platform;
  return (
    <div className={inline ? 'min-w-0' : 'mt-4 border-t border-neutral-200 pt-4 dark:border-neutral-800'}>
      <CheckedForm rules={SETTINGS_PLATFORM_CODE_RULES} action={setPlatformCodeAction} className="space-y-4 text-sm">
        <input type="hidden" name="storeId" value={storeId} />
        <input type="hidden" name="channelId" value={channel.id} />
        {platform ? (
          <input type="hidden" name="platform" value={platform} />
        ) : (
          <fieldset className="space-y-2">
            <legend className="font-medium">Which platform is this channel?</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <Radio field="platform" value="foodpanda" required defaultChecked={false} title="Foodpanda" detail="Its statements show a code of 3 to 12 letters or digits." />
              <Radio field="platform" value="grab" required defaultChecked={false} title="Grab" detail="Its statements show a long store ID." />
            </div>
          </fieldset>
        )}
        <div className="flex flex-wrap items-end gap-4">
          <Field
            label={platform ? CODE_LABEL[platform] : 'Store code from the platform’s statements'}
            rule={SETTINGS_PLATFORM_CODE_RULES.code}
            className={inline ? 'min-w-0 w-full flex-1' : 'w-full sm:w-72'}
          >
            <Input
              {...nativeAttrs(SETTINGS_PLATFORM_CODE_RULES.code)}
              required={!platform}
              defaultValue={channel.platformStoreCode ?? ''}
              placeholder={platform ? `The ${PLATFORM_NAME[platform]} code on its statements` : 'The code printed on the statements'}
              className="w-full"
            />
          </Field>
          <SubmitButton variant="primary">
            Save
          </SubmitButton>
        </div>
        {platform && (
          <p className="text-xs text-neutral-600 dark:text-neutral-400">Leave the box empty and press Save to remove the code. Admin only.</p>
        )}
      </CheckedForm>
    </div>
  );
}

/**
 * ⭐ **The remittance radios carry NO `defaultChecked` on a new channel, deliberately.**
 * `is_remitted_daily` is NOT NULL with no default in the schema — *"a channel whose remittance
 * behaviour nobody stated is a channel whose money nobody can account for"* — so the form must be
 * able to be un-answered, and the server refuses an un-answered one. A checkbox could not express
 * that: unchecked IS a value.
 *
 * ⚠️ The receivable field is always visible rather than revealed by JS. These screens are server
 * components with no client bundle, and the honest arrangement is to show the field with the
 * condition written next to it — the database's CHECK is what actually enforces the pairing.
 */
function ChannelFields({
  accounts,
  channel,
  nameField,
}: {
  accounts: { code: string; name: string }[];
  channel?: SalesChannelAdminRow;
  /** The name box, drawn by the caller INSIDE its own form so the live rule sits in the form that owns it (T-440 G2). */
  nameField: React.ReactNode;
}) {
  return (
    <div className="space-y-4 text-sm">
      <FormGrid>{nameField}</FormGrid>

      <fieldset className="space-y-2">
        <legend className="text-neutral-600 dark:text-neutral-400">Where does this money go?</legend>
        <Radio
          field="isRemittedDaily"
          value="true"
          required
          defaultChecked={channel?.isRemittedDaily === true}
          title="Reaches the till"
          detail="Counted in the day's remittance, like cash and cards."
        />
        <Radio
          field="isRemittedDaily"
          value="false"
          required
          defaultChecked={channel?.isRemittedDaily === false}
          title="Settles later"
          detail="A platform or customer owes us until it pays. Needs a receivable account below."
        />
      </fieldset>

      <FormGrid>
        {channel?.platform ? (
          // T-606: a delivery platform's receivable is fixed - shown, not chosen. The hidden value is what the save carries (the domain refuses anything else).
          <Field label={<span className="text-neutral-600 dark:text-neutral-400">Receivable account</span>}>
            <input type="hidden" name="receivableAccountCode" value={PLATFORM_RECEIVABLE_CODE} />
            <p className="mt-1">
              <strong>
                {PLATFORM_RECEIVABLE_CODE} · {platformReceivableOptions(accounts)[0]?.name ?? 'Channel receivable'}
              </strong>{' '}
              <span className="text-neutral-600 dark:text-neutral-400">(fixed for a delivery platform)</span>
            </p>
          </Field>
        ) : (
          <Field
            label={
              <span className="text-neutral-600 dark:text-neutral-400">
                Receivable account <span className="text-neutral-600 dark:text-neutral-400">(required when it settles later)</span>
              </span>
            }
          >
            <Select
              name="receivableAccountCode"
              defaultValue={channel?.receivableAccountCode ?? ''}
              className="mt-1 w-full"
            >
              <option value="">None (only when it reaches the till)</option>
              {accounts.map((a) => (
                <option key={a.code} value={a.code}>
                  {a.code} · {a.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </FormGrid>

      <fieldset className="space-y-2">
        <legend className="text-neutral-600 dark:text-neutral-400">
          When an order through this channel is wasted or refunded
        </legend>
        <Radio
          field="wastageTypeMode"
          value="tracked"
          defaultChecked={(channel?.wastageTypeMode ?? 'tracked') === 'tracked'}
          title="Review it"
          detail="Goes to the store's Wastage Monitor, can be disputed for 48 hours, and is charged automatically after 15 days if nobody decides."
        />
        <Radio
          field="wastageTypeMode"
          value="instant"
          defaultChecked={channel?.wastageTypeMode === 'instant'}
          title="Decide on the spot"
          detail="Whoever records it says what happens to the money, there and then. No review, no dispute window, no backstop."
        />
      </fieldset>

    </div>
  );
}

/**
 * ⚠️ **A radio group is scoped to its FORM, not to the document** (HTML: the group is the set of
 * radios sharing a name AND a form owner). So every card's edit form and the add form can each use
 * `name="isRemittedDaily"` without fighting — no per-form name mangling is needed, and adding one
 * would only make the action read a key it does not know.
 *
 * Touch targets are full-width rows, not bare dots — phone portrait is the canvas.
 */
function Radio({
  field,
  value,
  defaultChecked,
  required,
  title,
  detail,
}: {
  field: string;
  value: string;
  defaultChecked: boolean;
  /** ⭐ Only the remittance pair sets this: it is the field with no schema default, so "unanswered"
   *  must be refusable. The browser refuses first; the server refuses regardless. */
  required?: boolean;
  title: string;
  detail: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-neutral-200 p-4 hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900">
      <input
        type="radio"
        name={field}
        value={value}
        defaultChecked={defaultChecked}
        required={required}
        className="mt-1"
      />
      <span>
        <span className="block font-medium">{title}</span>
        <span className="block text-xs text-neutral-600 dark:text-neutral-400">{detail}</span>
      </span>
    </label>
  );
}

function ZoneLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{children}</p>;
}

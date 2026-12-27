import { Fragment } from 'react';
import { EditableRecord } from '@/components/forms';
import { Field, FormGrid, HelpTip, Input, Select, SwitchField, Textarea } from '@/components/ui';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { PhotoUpload } from '@/components/upload/PhotoUpload';
import { SETTINGS_ONLINE_ORDERING_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import type { OnlineSettingsView } from '@shareat/domain';
import type { typedFor } from '@/lib/keep-typing';
import { setOnlineSettingsAction } from './actions';
import { NOT_SET_UP_NOTE, OPEN_MODE_LABEL, WALLET_MISSING_NOTE, settingRows } from './lib';

/** The store's one online-ordering record: a compact read view, and one Edit that saves all of it or none. */
export function SettingsSection({ storeId, settings, canWallet, typed, errorText }: { storeId: string; settings: OnlineSettingsView; canWallet: boolean; typed: ReturnType<typeof typedFor>; errorText?: string | undefined }) {
  const { hasRow, ...values } = settings;
  const qr = values.walletQrFileId ? ({ fileId: values.walletQrFileId, kind: 'image' } as const) : undefined;
  const fields = typed?.kind === 'typed' ? typed.fields : {};
  const kept = { fileId: typeof fields.walletQrFileId === 'string' ? fields.walletQrFileId : undefined, removed: fields.walletQrRemoved === '1' };
  const hidden = { storeId, ...Object.fromEntries(Object.entries(values).map(([k, v]) => [`orig_${k}`, String(v)])) };
  return (
    <section data-online-settings className="space-y-4 rounded-lg border border-surface-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">Settings</h2>
        <EditableRecord action={setOnlineSettingsAction} label="online ordering" hidden={hidden} typed={typed} errorText={errorText} rules={SETTINGS_ONLINE_ORDERING_RULES}>
          <FormGrid>
            <Field size="S" label="Open mode" hint="Auto takes orders between the opening and closing times. Open and Closed ignore the times." rule={SETTINGS_ONLINE_ORDERING_RULES.openMode}>
              <Select name="openMode" defaultValue={values.openMode} className="w-full">
                {Object.entries(OPEN_MODE_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </Select>
            </Field>
            <Field size="S" label="Opens at" rule={SETTINGS_ONLINE_ORDERING_RULES.opensAt}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.opensAt)} type="time" defaultValue={values.opensAt} className="w-full" />
            </Field>
            <Field size="S" label="Closes at" hint="A closing time earlier than the opening time means after midnight." rule={SETTINGS_ONLINE_ORDERING_RULES.closesAt}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.closesAt)} type="time" defaultValue={values.closesAt} className="w-full" />
            </Field>
            <div className="erp-fs-L flex flex-wrap gap-x-4">
              <SwitchField name="pickupOn" defaultOn={values.pickupOn} label="Pickup" />
              <SwitchField name="deliveryOn" defaultOn={values.deliveryOn} label="Delivery" />
            </div>
            <Field size="S" label="Preparation minutes" hint="From 5 to 240." rule={SETTINGS_ONLINE_ORDERING_RULES.prepMinutes}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.prepMinutes)} defaultValue={values.prepMinutes} className="w-full text-right" />
            </Field>
            <Field size="S" label="Delivery fee" hint="Needed before delivery can be on." rule={SETTINGS_ONLINE_ORDERING_RULES.deliveryFee}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.deliveryFee)} defaultValue={values.deliveryFee} className="w-full text-right" />
            </Field>
            <Field size="S" label="Delivery radius (km)" hint="Empty means no limit. A radius needs the map position." rule={SETTINGS_ONLINE_ORDERING_RULES.deliveryRadiusKm}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.deliveryRadiusKm)} inputMode="decimal" defaultValue={values.deliveryRadiusKm} className="w-full text-right" />
            </Field>
            <Field size="S" label="Minimum order" hint="Empty means no minimum." rule={SETTINGS_ONLINE_ORDERING_RULES.minOrder}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.minOrder)} defaultValue={values.minOrder} className="w-full text-right" />
            </Field>
            <Field size="S" label="Latitude" hint="The store's map position, for the delivery radius." rule={SETTINGS_ONLINE_ORDERING_RULES.lat}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.lat)} defaultValue={values.lat} className="w-full text-right" />
            </Field>
            <Field size="S" label="Longitude" rule={SETTINGS_ONLINE_ORDERING_RULES.lng}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.lng)} defaultValue={values.lng} className="w-full text-right" />
            </Field>
            <Field size="S" label="Contact phone" rule={SETTINGS_ONLINE_ORDERING_RULES.contactPhone}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.contactPhone)} defaultValue={values.contactPhone} className="w-full" />
            </Field>
            <Field size="S" label="Wallet name" rule={SETTINGS_ONLINE_ORDERING_RULES.walletName}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.walletName)} defaultValue={values.walletName} disabled={!canWallet} autoComplete="off" className="w-full" />
            </Field>
            <Field size="S" label="Wallet number" hint="Customers send their payment to this number." rule={SETTINGS_ONLINE_ORDERING_RULES.walletNumber}>
              <Input {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.walletNumber)} defaultValue={values.walletNumber} disabled={!canWallet} autoComplete="off" className="w-full" />
            </Field>
            {/* Not a Field: that is a <label>, which would pass a click inside the picture viewer on to the first button. */}
            <div className="erp-form-field erp-fs-S min-w-0">
              <span className="erp-field-label block text-sm font-medium leading-5 text-ink">
                Wallet QR
                <HelpTip label="Wallet QR">Customers scan it instead of typing the number.</HelpTip>
              </span>
              <div className="erp-field-control mt-1 min-w-0"> {/* spacing-ok: the label gap Field itself uses, so the boxes line up */}
                <PhotoUpload key={values.walletQrFileId || 'none'} name="walletQr" purpose="site_wallet_qr" label="Wallet QR picture" storeId={storeId} existing={qr} kept={canWallet ? kept : undefined} formField locked={!canWallet} />
              </div>
            </div>
            <Field size="L" label="Service note" hint="Shown to customers, for example the areas you deliver to." rule={SETTINGS_ONLINE_ORDERING_RULES.serviceNote}>
              <Textarea {...nativeAttrs(SETTINGS_ONLINE_ORDERING_RULES.serviceNote)} defaultValue={values.serviceNote} rows={3} className="w-full" />
            </Field>
          </FormGrid>
          {!canWallet && <p className="mt-2 text-sm text-muted">Only an admin can change the wallet name, number and QR.</p>}
        </EditableRecord>
      </div>
      {!hasRow && <p className="text-sm">{NOT_SET_UP_NOTE}</p>}
      {(values.walletName === '' || values.walletNumber === '') && <p className="text-sm" data-wallet-missing>{WALLET_MISSING_NOTE}</p>}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm md:grid-cols-4">
        {settingRows(values).map((r) => (
          <Fragment key={r.label}>
            <div className={r.label === 'Service note' ? 'col-span-full min-w-0' : 'min-w-0'}>
              <dt className="text-muted">{r.label}</dt>
              <dd className="whitespace-pre-line break-words">{r.value}</dd>
            </div>
            {r.label === 'Wallet number' && (
              <div className="min-w-0" data-wallet-qr>
                <dt className="text-muted">Wallet QR</dt>
                <dd>{qr ? <PhotoThumb purpose="site_wallet_qr" label="Wallet QR picture" existing={qr} size="tile" /> : 'Not set'}</dd>
              </div>
            )}
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

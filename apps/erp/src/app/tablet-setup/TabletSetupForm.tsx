'use client';

/**
 * T-667 S3 - the guided set-up screen, on the tablet. App check -> Store -> Name -> What it is for (Cashier only until S7) -> a sentence that
 * says what will happen -> Done. Replacing a store's live tablet turns the box amber and asks for its name to be typed back; the SERVER
 * compares it with the label it loads, so what is typed here is only a request.
 */
import { useState } from 'react';
import { TABLET_SETUP_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { Banner, DialogActions, Field, FormGrid, Input, Select } from '@/components/ui';
import { PendingSalesFence } from '../settings/pos-tablet/PendingSalesFence';
import { setUpTabletAction } from './actions';
import { APP_CHECK_LINE, type AppCheck } from './app-check';

export interface SetUpStoreOption {
  readonly id: string;
  readonly name: string;
  /** The store's live tablets (T-676: several). Each may be replaced; `registerNo` is the cash register the replacement keeps. */
  readonly liveTablets: readonly { id: string; label: string; registerNo: number | null }[];
  /** The cash register an ADDED tablet gets. */
  readonly newRegisterNo: number;
}

/** `replacing` = the live tablet being replaced, or null for the default, adding another tablet. */
export function summarySentence(s: SetUpStoreOption, replacing: { label: string; registerNo: number | null } | null): string {
  if (replacing) {
    const keeps = replacing.registerNo === null ? 'a new cash register' : `Cash register ${replacing.registerNo}`;
    return `This replaces ${replacing.label} at ${s.name}. The new tablet takes ${keeps}${replacing.registerNo === null ? '' : ' and the receipt numbers carry on'}. ${replacing.label} is signed out and stops working.`;
  }
  return s.liveTablets.length === 0
    ? `This becomes ${s.name}'s first cashier tablet, Cash register ${s.newRegisterNo}.`
    : `This is another cashier tablet at ${s.name}, with its own Cash register ${s.newRegisterNo}. The ${s.liveTablets.length === 1 ? 'other tablet keeps' : 'other tablets keep'} working.`;
}

export function TabletSetupForm({ stores, appCheck }: { stores: readonly SetUpStoreOption[]; appCheck: AppCheck }) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? '');
  const [useAnyway, setUseAnyway] = useState(false);
  const [replaceId, setReplaceId] = useState('');
  const store = stores.find((s) => s.id === storeId) ?? stores[0];
  const replacing = store?.liveTablets.find((t) => t.id === replaceId) ?? null;

  if (appCheck === 'erp') {
    return <Banner full tone="warning">{APP_CHECK_LINE.erp}</Banner>;
  }
  if (!store) return null;

  if (appCheck === 'browser' && !useAnyway) {
    return (
      <div className="space-y-4">
        <Banner full tone="warning">{APP_CHECK_LINE.browser}</Banner>
        <button
          type="button"
          onClick={() => setUseAnyway(true)}
          className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-2"
        >
          Use this browser anyway
        </button>
      </div>
    );
  }

  return (
    <CheckedForm rules={TABLET_SETUP_RULES} action={setUpTabletAction} className="space-y-4 text-sm">
      <PendingSalesFence>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">{APP_CHECK_LINE[appCheck]}</p>

        <FormGrid layout="fields">
          <Field label="Store" width="name">
            <Select name="storeId" value={storeId} onChange={(e) => (setStoreId(e.target.value), setReplaceId(''))}>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Name for this tablet" width="name" rule={TABLET_SETUP_RULES.label}>
            <Input {...nativeAttrs(TABLET_SETUP_RULES.label)} placeholder="Counter 1" autoComplete="off" />
          </Field>
        </FormGrid>

        <div className="space-y-2">
          <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">What it is for</p>
          <input type="hidden" name="job" value="cashier" />
          <div className="flex min-h-11 items-center gap-2 rounded-lg border-2 border-neutral-900 p-4 dark:border-neutral-100" aria-label="Cashier, selected">
            <span>
              <span className="block font-medium">Cashier</span>
              <span className="block text-xs text-neutral-500 dark:text-neutral-400">Sell and print receipts</span>
            </span>
          </div>
        </div>

        {store.liveTablets.length > 0 ? (
          <Field label="This tablet is" width="name">
            <Select name="replacePairingId" value={replaceId} onChange={(e) => setReplaceId(e.target.value)}>
              <option value="">Another tablet (adds a cash register)</option>
              {store.liveTablets.map((t) => (
                <option key={t.id} value={t.id}>
                  Replacing {t.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        <div className={`rounded-lg border p-4 ${replacing ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/30' : 'border-neutral-300 dark:border-neutral-700'}`}>
          <p>{summarySentence(store, replacing)}</p>
          {replacing ? (
            <div className="mt-4">
              <Field label={`Type "${replacing.label}" to replace it`} width="name">
                <Input name="replaceConfirm" autoComplete="off" />
              </Field>
            </div>
          ) : null}
        </div>

        <DialogActions>
          <SubmitButton variant="primary">
            Done
          </SubmitButton>
        </DialogActions>
      </PendingSalesFence>
    </CheckedForm>
  );
}

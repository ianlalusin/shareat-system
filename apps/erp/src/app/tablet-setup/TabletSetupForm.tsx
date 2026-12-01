'use client';

/**
 * T-667 S3 - the guided set-up screen, on the tablet. App check -> Store -> Name -> What it is for (Cashier only until S7) -> a sentence that
 * says what will happen -> Done. Replacing a store's live tablet turns the box amber and asks for its name to be typed back; the SERVER
 * compares it with the label it loads, so what is typed here is only a request.
 */
import { useState } from 'react';
import { TABLET_SETUP_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { Banner, Button, DialogActions, Field, FormGrid, Input, Select } from '@/components/ui';
import { PendingSalesFence } from '../settings/pos-tablet/PendingSalesFence';
import { setUpTabletAction } from './actions';
import { APP_CHECK_LINE, type AppCheck } from './app-check';

export interface SetUpStoreOption {
  readonly id: string;
  readonly name: string;
  /** The store's live tablet, if it has one (set-up would replace it). */
  readonly liveLabel: string | null;
  readonly registerNo: number;
}

export function summarySentence(s: SetUpStoreOption): string {
  return s.liveLabel
    ? `This replaces ${s.liveLabel} at ${s.name}. The new tablet keeps Cash register ${s.registerNo} and the receipt numbers carry on. ${s.liveLabel} is signed out and stops working.`
    : `This becomes ${s.name}'s cashier tablet, Cash register ${s.registerNo}.`;
}

export function TabletSetupForm({ stores, appCheck }: { stores: readonly SetUpStoreOption[]; appCheck: AppCheck }) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? '');
  const [useAnyway, setUseAnyway] = useState(false);
  const store = stores.find((s) => s.id === storeId) ?? stores[0];

  if (appCheck === 'erp') {
    return <Banner tone="warning">{APP_CHECK_LINE.erp}</Banner>;
  }
  if (!store) return null;

  if (appCheck === 'browser' && !useAnyway) {
    return (
      <div className="space-y-3">
        <Banner tone="warning">{APP_CHECK_LINE.browser}</Banner>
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
    <CheckedForm rules={TABLET_SETUP_RULES} action={setUpTabletAction} className="space-y-5 text-sm">
      <PendingSalesFence>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">{APP_CHECK_LINE[appCheck]}</p>

        <FormGrid layout="fields">
          <Field label="Store" width="name">
            <Select name="storeId" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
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
          <div className="flex min-h-11 items-center gap-3 rounded-lg border-2 border-neutral-900 p-3 dark:border-neutral-100" aria-label="Cashier, selected">
            <span>
              <span className="block font-medium">Cashier</span>
              <span className="block text-xs text-neutral-500 dark:text-neutral-400">Sell and print receipts</span>
            </span>
          </div>
        </div>

        <div className={`rounded-lg border p-3 ${store.liveLabel ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/30' : 'border-neutral-300 dark:border-neutral-700'}`}>
          <p>{summarySentence(store)}</p>
          {store.liveLabel ? (
            <div className="mt-3">
              <Field label={`Type "${store.liveLabel}" to replace it`} width="name">
                <Input name="replaceConfirm" autoComplete="off" />
              </Field>
            </div>
          ) : null}
        </div>

        <DialogActions>
          <Button type="submit" variant="primary">
            Done
          </Button>
        </DialogActions>
      </PendingSalesFence>
    </CheckedForm>
  );
}

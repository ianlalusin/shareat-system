import { EditableRecord } from '@/components/forms';
import { SwitchField } from '@/components/ui';
import { setStoreDinerAppAction } from './actions';
import { posModeWord, statusSentence, type CustomerAppView } from './lib';

/**
 * T-727 rule 1: the STORE's switch for the diner app. It works at a store only when the company switch AND this one are on AND the POS at the store is running. One Edit for the
 * store's record. The company rules and the refill pacing are linked, not duplicated.
 */
export function StoreSwitchSection({ storeId, storeName, view }: { storeId: string; storeName: string; view: CustomerAppView }) {
  return (
    <section data-customer-app-switch className="space-y-2 rounded-lg border border-surface-border p-4">
      <h2 className="font-medium">
        Diner app at {storeName}{' '}
        <span className="ml-1 inline-flex rounded-full bg-canvas px-2 py-0.5 text-xs font-normal text-muted">{view.storeOn ? 'Switched on' : 'Switched off'}</span>
      </h2>
      <p className="text-sm">{statusSentence(view)}</p>
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted">Whole company</dt>
          <dd>{view.orgOn ? 'On' : 'Off'}</dd>
        </div>
        <div>
          <dt className="text-muted">POS at this store</dt>
          <dd>{posModeWord(view.posMode)}</dd>
        </div>
      </dl>
      {view.canManage && (
        <EditableRecord action={setStoreDinerAppAction} label="Diner app switch" hidden={{ storeId }} typed={null} quiet>
          <SwitchField name="enabled" defaultOn={view.storeOn} label="Diner app on at this store" />
          <p className="text-xs text-muted">When it is off, diners cannot join a table here, whatever the company switch says. Switching it off signs joined phones out on their next tap.</p>
        </EditableRecord>
      )}
      <p className="text-xs text-muted">
        Company-wide rules (the company switch and how many hours a table code lasts) are in{' '}
        <a href="/settings/business-rules" className="underline">
          Business rules
        </a>
        . How soon a table may ask for another refill is set on{' '}
        <a href="/menu/refill-rules" className="underline">
          Refill rules
        </a>
        .
      </p>
    </section>
  );
}

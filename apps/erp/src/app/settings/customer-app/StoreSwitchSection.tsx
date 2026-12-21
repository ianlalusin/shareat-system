import { EditableRecord } from '@/components/forms';
import { Badge, SwitchField, SignalTip } from '@/components/ui';
import { setStoreDinerAppAction } from './actions';
import type { typedFor } from '@/lib/keep-typing';
import { posModeWord, statusSentence, type CustomerAppView } from './lib';

/**
 * T-727 rule 1: the STORE's switch for the diner app. It works at a store only when the company switch AND this one are on AND the POS at the store is running. One Edit for the
 * store's record. The company rules and the refill pacing are linked, not duplicated.
 */
export function StoreSwitchSection({ storeId, storeName, view, typed }: { storeId: string; storeName: string; view: CustomerAppView; typed: ReturnType<typeof typedFor> }) {
  return (
    <section data-customer-app-switch className="space-y-2 rounded-lg border border-surface-border p-4">
      <h2 className="font-medium">
        Diner app at {storeName}{' '}
        <Badge tone={view.storeOn ? 'success' : 'closed'} label={view.storeOn ? 'Switched on' : 'Switched off'} />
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
        <EditableRecord action={setStoreDinerAppAction} label="Diner app switch" hidden={{ storeId }} typed={typed} quiet>
          <SwitchField name="enabled" defaultOn={view.storeOn} label="Diner app on at this store" />
          <SignalTip kind="help" label="Diner app switch">When it is off, diners cannot join a table here, whatever the company switch says. Switching it off signs joined phones out on their next tap.</SignalTip>
        </EditableRecord>
      )}
      <div className="flex flex-wrap gap-x-4 text-sm">
        <a href="/settings/business-rules" className="inline-flex min-h-11 items-center underline">
          Business rules (company switch, code hours)
        </a>
        <a href="/menu/refill-rules" className="inline-flex min-h-11 items-center underline">
          Refill rules (how soon a table may ask again)
        </a>
      </div>
    </section>
  );
}

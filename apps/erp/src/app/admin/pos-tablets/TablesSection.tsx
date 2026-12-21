import { POS_STAND_NAME_RULES, POS_TABLE_ADD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { standLabel } from '@shareat/domain/pos/stand-label';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { CheckedForm } from '@/components/forms';
import { ConfirmDestructive, DialogActions, Field, FormGrid, FormModal, Input, Select, EmptyNote, SignalTip } from '@/components/ui';
import { addTablesAction, renameTableAction, retireTableAction } from './actions';
import type { TableView } from './lib';

/**
 * T-633 (docs/tasks/633-tables-screen.md) + T-655 (table names): the store's tables, the ones a cashier seats a party at on the till. Each store has its own.
 * Add takes one number or a range ("1 to 20") in one go; Retire picks one table and asks once. A retired number is never reused, so it is listed in a collapsed "Retired" block.
 * T-655: each active table is a row with its number, an inline Name box and Save, and Clear name; the name replaces "Stand N" on the tablet, kitchen slips and receipts.
 * Rows are in number order. `canManage` (`manage_store_settings` at the store) only decides whether the controls are drawn; the domain gates every write again.
 * Lives on the store's own page (Setup, Stores, a store, "Selling at this store"): it was on `/admin/pos-tablets`.
 */
function RetiredChips({ tables }: { tables: TableView[] }) {
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Retired table numbers">
      {[...tables].sort((a, b) => a.number - b.number).map((t) => (
        <li key={t.id} data-table className="inline-flex min-w-9 items-center justify-center rounded-full border border-dashed border-surface-border px-2 py-0.5 text-sm tabular-nums text-muted line-through">
          {t.number}
        </li>
      ))}
    </ul>
  );
}

function TableRow({ table, storeId, canManage }: { table: TableView; storeId: string; canManage: boolean }) {
  return (
    <li data-table className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
      <span className="w-14 shrink-0 text-lg font-semibold tabular-nums">{table.number}</span>
      {canManage ? (
        <>
          <CheckedForm rules={POS_STAND_NAME_RULES} action={renameTableAction} className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-sm">
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="standId" value={table.id} />
            <Field label="Name" width="name" rule={POS_STAND_NAME_RULES.name}>
              <Input
                {...nativeAttrs(POS_STAND_NAME_RULES.name)}
                aria-label={`Name for table ${table.number}`}
                defaultValue={table.name ?? ''}
                placeholder={standLabel({ number: table.number })}
                autoComplete="off"
              />
            </Field>
            <SubmitButton variant="secondary">
              Save
            </SubmitButton>
          </CheckedForm>
          {table.name ? (
            <form action={renameTableAction}>
              <input type="hidden" name="storeId" value={storeId} />
              <input type="hidden" name="standId" value={table.id} />
              <input type="hidden" name="name" value="" />
              <SubmitButton variant="secondary">
                Clear name
              </SubmitButton>
            </form>
          ) : null}
        </>
      ) : (
        <span className="text-sm">{table.name ?? <span className="text-muted">No name</span>}</span>
      )}
    </li>
  );
}

export function TablesSection({
  store,
  active,
  retired,
  canManage,
}: {
  store: { id: string; name: string };
  active: TableView[];
  retired: TableView[];
  canManage: boolean;
}) {
  const sorted = [...active].sort((a, b) => a.number - b.number);
  return (
    <section data-tables className="space-y-4 rounded-lg border border-surface-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h3 className="font-medium">
          Tables <span className="font-normal text-muted">({active.length})</span>
        </h3>
        {canManage && (
          <div className="flex flex-wrap items-center gap-2">
            {active.length > 0 && (
              <FormModal trigger="Retire" triggerLabel="Retire a table" triggerIcon={null} triggerVariant="secondary" title="Retire a table" size="sm">
                <form action={retireTableAction} className="space-y-4 text-sm">
                  <input type="hidden" name="storeId" value={store.id} />
                  <label className="flex flex-col gap-1">
                    <span>Table</span>
                    {/* No placeholder: a select starts on its first option (the lowest number), so it is never empty. `retirePosStand` checks the id again. */}
                    <Select name="standId">
                      {sorted.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name ? `${t.number} · ${standLabel({ number: t.number, name: t.name })}` : t.number}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <SignalTip kind="help" label="Retiring a table">A table with an open bill cannot be retired. A retired number is never used again at {store.name}.</SignalTip>
                  <DialogActions>
                    <ConfirmDestructive tier="confirm" label="Retire" consequence="Retire this table? The tablet stops showing it after its next refresh. Past sales keep it." />
                  </DialogActions>
                </form>
              </FormModal>
            )}
            <FormModal trigger="+ Add tables" title="Add tables" size="sm">
              <CheckedForm rules={POS_TABLE_ADD_RULES} action={addTablesAction} className="space-y-4 text-sm">
                <input type="hidden" name="storeId" value={store.id} />
                <FormGrid layout="fields">
                  <Field label="Table number, or a range" width="short" rule={POS_TABLE_ADD_RULES.numbers}>
                    <Input {...nativeAttrs(POS_TABLE_ADD_RULES.numbers)} autoComplete="off" inputMode="text" placeholder="1 to 20" />
                  </Field>
                </FormGrid>
                <SignalTip kind="help" label="Table numbers">One number like 5, or a range like 1 to 20 or 1-20 (up to 200 at a time). Numbers already there are skipped.</SignalTip>
                <DialogActions>
                  <SubmitButton variant="primary">
                    Add
                  </SubmitButton>
                </DialogActions>
              </CheckedForm>
            </FormModal>
          </div>
        )}
      </div>
      <p className="text-xs text-neutral-500 dark:text-neutral-400">
        The tables a cashier at {store.name} can seat a party at. A change reaches the tablet after its next refresh. Name is optional. Shown on the tablet, kitchen slips and receipts instead of the number.
      </p>
      {active.length === 0 ? (
        <EmptyNote>No tables at {store.name} yet.{canManage ? ' Add a range like 1 to 20.' : ''}</EmptyNote>
      ) : (
        <ul aria-label="Tables" className="divide-y divide-surface-border">
          {sorted.map((t) => (
            <TableRow key={t.id} table={t} storeId={store.id} canManage={canManage} />
          ))}
        </ul>
      )}
      {retired.length > 0 && (
        <details className="text-xs text-neutral-500 dark:text-neutral-400">
          <summary className="inline-flex min-h-11 cursor-pointer items-center [@media(pointer:fine)]:min-h-8">Retired ({retired.length})</summary>
          <div className="mt-2">
            <RetiredChips tables={retired} />
          </div>
        </details>
      )}
    </section>
  );
}

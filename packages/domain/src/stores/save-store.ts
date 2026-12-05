/**
 * T-689 S2 - the store record's ONE save ("Edit store": details + how it keeps stock). Thin on purpose: it owns no rule. It loads the
 * store, compares each submitted field with what is stored, and calls the EXISTING rule owner only for a field that changed, all in the
 * caller's transaction (domain functions take a `tx`, never open one - T-398 S2), so a refusal anywhere rolls the whole save back.
 *
 * Gate: both rule owners (`updateStoreDetails`, `setStoreStockModel`) call `authorize(manage_stores)`. This function calls the SAME
 * `authorize` up front so that a person without it is refused even when nothing changed (never a silent "Nothing to change").
 *
 * Order: 1 details (name, timezone, address, contact, TIN branch), 2 stock model. They do not depend on each other; details first
 * because it is the likelier refusal (a typed value) and the stock-model pre-flight reads rooms.
 *
 * NOT here, on purpose: the opening date (its own confirm step over follower assets), the POS mode (a live switch with a reason),
 * and the charge options (per row). Each keeps its own action.
 */
import { authorize, type Actor } from '@shareat/auth';
import { storesRepo, type Tx } from '@shareat/db';
import { gone } from '../shared/refusal';
import { refuseAtField } from '../shared/field-refusal';
import type { StockModel } from '../stock-locations/rules';
import { setStoreStockModel, updateStoreDetails } from './service';

/** A field left out (`undefined`) was not on the form: it is not looked at. `''` for address/contact/TIN means "cleared". */
export interface SaveStoreInput {
  storeId: string;
  name?: string;
  timezone?: string;
  address?: string | null;
  contactNumber?: string | null;
  tinBranchCode?: string | null;
  stockModel?: StockModel;
}

/** The control keys a refusal can name. */
export type SaveStoreField = 'name' | 'timezone' | 'address' | 'contactNumber' | 'tinBranchCode' | 'stockModel';

const LABELS: Record<Exclude<SaveStoreField, 'stockModel'>, string> = {
  name: 'Name',
  timezone: 'Timezone',
  address: 'Trading address',
  contactNumber: 'Contact number',
  tinBranchCode: 'TIN branch code',
};

/** A refusal from the details owner belongs to the TIN branch box when its own text is about it, else to the Name box. */
function detailsFieldOf(err: unknown): SaveStoreField {
  const raw = err instanceof Error ? `${err.message} ${(err as { userMessage?: string }).userMessage ?? ''}`.toLowerCase() : '';
  if (raw.includes('branch') || raw.includes('tin')) return 'tinBranchCode';
  if (raw.includes('timezone') || raw.includes('time zone')) return 'timezone';
  return 'name';
}

export async function saveStore(tx: Tx, actor: Actor, input: SaveStoreInput): Promise<{ changed: string[] }> {
  await authorize(tx, actor, 'manage_stores', {});
  const store = await storesRepo.getById(tx, actor.orgId, input.storeId);
  if (!store) throw gone(`saveStore: store ${input.storeId} does not exist.`, 'store');
  const changed: string[] = [];

  // 1. Details (manage_stores, enforced by updateStoreDetails). The name always rides along so the screen's own rules judge the patch.
  const patch: { name: string; timezone?: string; address?: string | null; contactNumber?: string | null; tinBranchCode?: string | null } = { name: input.name ?? store.name };
  const stored: Record<Exclude<SaveStoreField, 'stockModel'>, string> = {
    name: store.name,
    timezone: store.timezone,
    address: store.address ?? '',
    contactNumber: store.contactNumber ?? '',
    tinBranchCode: store.tinBranchCode ?? '',
  };
  if (input.name !== undefined && input.name.trim() !== stored.name) changed.push(LABELS.name);
  if (input.timezone !== undefined && input.timezone !== '' && input.timezone !== stored.timezone) {
    patch.timezone = input.timezone;
    changed.push(LABELS.timezone);
  }
  for (const key of ['address', 'contactNumber', 'tinBranchCode'] as const) {
    const v = input[key];
    if (v === undefined) continue;
    if ((v ?? '') !== stored[key]) {
      patch[key] = v === '' ? null : v;
      changed.push(LABELS[key]);
    }
  }
  if (changed.length > 0) {
    try {
      await updateStoreDetails(tx, actor, input.storeId, patch);
    } catch (err) {
      throw refuseAtField(detailsFieldOf(err), err);
    }
  }

  // 2. Stock model (manage_stores, enforced by setStoreStockModel, which runs the room-count pre-flight).
  if (input.stockModel !== undefined && input.stockModel !== store.stockModel) {
    try {
      await setStoreStockModel(tx, actor, input.storeId, input.stockModel);
    } catch (err) {
      throw refuseAtField('stockModel', err);
    }
    changed.push('How this store keeps stock');
  }
  return { changed };
}

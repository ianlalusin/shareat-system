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
import { fieldOfError, refuseAtField } from '../shared/field-refusal';
import { judge, staleRefusal, type Verdict } from '../shared/stale-edit';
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
  /** What the form showed when it was opened (M1). A part left out means "the current value". Only what the person changed since is written. */
  opened?: { name?: string; timezone?: string; address?: string | null; contactNumber?: string | null; tinBranchCode?: string | null; stockModel?: StockModel };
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

export async function saveStore(tx: Tx, actor: Actor, input: SaveStoreInput): Promise<{ changed: string[] }> {
  await authorize(tx, actor, 'manage_stores', {});
  const store = await storesRepo.getById(tx, actor.orgId, input.storeId);
  if (!store) throw gone(`saveStore: store ${input.storeId} does not exist.`, 'store');
  const changed: string[] = [];
  const o = input.opened ?? {};

  // Decide first, before anything is written: what the person changed (posted vs OPENED), and whether someone else changed the same field since.
  const stored: Record<Exclude<SaveStoreField, 'stockModel'>, string> = {
    name: store.name,
    timezone: store.timezone,
    address: store.address ?? '',
    contactNumber: store.contactNumber ?? '',
    tinBranchCode: store.tinBranchCode ?? '',
  };
  const verdict = (key: Exclude<SaveStoreField, 'stockModel'>): Verdict => {
    const posted = input[key];
    if (posted === undefined || (key === 'timezone' && posted === '')) return 'skip';
    const v = judge((o[key] ?? stored[key]).trim(), (posted ?? '').trim(), stored[key].trim());
    if (v === 'stale') throw staleRefusal(key, 'store');
    return v;
  };
  const verdicts = { name: verdict('name'), timezone: verdict('timezone'), address: verdict('address'), contactNumber: verdict('contactNumber'), tinBranchCode: verdict('tinBranchCode') };
  const stockV: Verdict = input.stockModel === undefined ? 'skip' : judge(o.stockModel ?? store.stockModel, input.stockModel, store.stockModel);
  if (stockV === 'stale') throw staleRefusal('stockModel', 'store');

  // 1. Details (manage_stores, enforced by updateStoreDetails). The name always rides along so the screen's own rules judge the patch.
  const patch: { name: string; timezone?: string; address?: string | null; contactNumber?: string | null; tinBranchCode?: string | null } = {
    name: verdicts.name === 'apply' ? (input.name as string) : store.name,
  };
  if (verdicts.name === 'apply') changed.push(LABELS.name);
  if (verdicts.timezone === 'apply') {
    patch.timezone = input.timezone as string;
    changed.push(LABELS.timezone);
  }
  for (const key of ['address', 'contactNumber', 'tinBranchCode'] as const) {
    if (verdicts[key] !== 'apply') continue;
    const v = input[key];
    patch[key] = v === '' ? null : (v as string | null);
    changed.push(LABELS[key]);
  }
  if (changed.length > 0) {
    try {
      await updateStoreDetails(tx, actor, input.storeId, patch);
    } catch (err) {
      throw refuseAtField(fieldOfError(err, 'name'), err);
    }
  }

  // 2. Stock model (manage_stores, enforced by setStoreStockModel, which runs the room-count pre-flight).
  if (stockV === 'apply') {
    try {
      await setStoreStockModel(tx, actor, input.storeId, input.stockModel as StockModel);
    } catch (err) {
      throw refuseAtField('stockModel', err);
    }
    changed.push('How this store keeps stock');
  }
  return { changed };
}

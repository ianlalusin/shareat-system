/**
 * T-634 (migration 0287) - the org's MASTER LIST of charges (Leftover, Extra griller...), and each store's switch for one. `docs/tasks/634-central-charges.md`.
 * The shape is T-629's payment options (`payment-options.ts`): one list per org; a store switches an option on by holding an ACTIVE `pos_charge_presets` row; the
 * option owns the NAME, the AMOUNT and PER UNIT of every store row (a 0287 trigger mirrors them), so the snapshot, the tablet and the sale read the store row unchanged.
 *
 * Capabilities, `authorize()` the first statement of every write, every write audited:
 * - the master list: `manage_menu`, ORG scope (admin and super admin; a store manager and a cashier are refused). A charge is part of what the brand sells and at
 *   what price, which is what `manage_menu` governs (the brand's menu master, org-wide). `manage_chart_of_accounts` (T-629's) is about where money is booked, not
 *   prices; `set_menu_price` is store-scoped, the opposite of "uniform across the brand".
 * - a store's switch: `manage_store_settings` at the STORE (as Discounts, T-622).
 *
 * A changed amount reaches the next charge added at every store. A charge already on a table, or on a receipt, keeps the amount it was added at: `charges.ts`
 * copies the name and unit amount into `table_session_charges` when it is added, and `sale.ts` copies those rows onto the receipt.
 * A rename is retire + add (the 0287 guard freezes the name), as T-627 had it.
 */
import { auditLogRepo, posStoreSetupRepo, posV2Repo, type Tx } from '@shareat/db';
import { uniqueConstraintOf } from '@shareat/db/pg-error';
import { authorize, type Actor } from '@shareat/auth';
import { decimal, money } from '@shareat/core/money';
import { gone, refuse, type RefusalError } from '../shared/refusal';
import { checkChargePreset } from './store-setup';
import { uuidInput } from './shared';

const MASTER = 'manage_menu' as const;
const STORE = 'manage_store_settings' as const;

/** The a-z0-9 key of a name (the same expression as `charge_options_org_name_unique`), so "Extra-griller" is "Extra griller". */
export function chargeKey(name: string): string {
  const k = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return k === '' ? name.trim().toLowerCase() : k;
}

async function bump(tx: Tx, orgId: string, storeId: string): Promise<void> {
  if (await posV2Repo.getPosStore(tx, orgId, storeId)) await posV2Repo.bumpStateVersion(tx, orgId, storeId);
}

/** The percent in an audit row, only on a percent charge (an amount charge's rows read as before). */
const pct = (percent: string | null | undefined): { percent?: string } => (percent ? { percent } : {});

/** DEF-1085: the service-charge flag in an audit row when true (false keeps unmarked rows readable as before). */
const svc = (isServiceCharge: boolean): { isServiceCharge?: true } => (isServiceCharge ? { isServiceCharge: true } : {});

function constraintOf(err: unknown): string | undefined {
  return uniqueConstraintOf(err);
}

export async function createChargeOption(tx: Tx, actor: Actor, input: { name: unknown; amount?: unknown; perUnit?: unknown; valueType?: unknown; percent?: unknown; isServiceCharge?: unknown }): Promise<{ id: string }> {
  await authorize(tx, actor, MASTER, {});
  const c = checkChargePreset(input);
  if (input.isServiceCharge !== undefined && typeof input.isServiceCharge !== 'boolean') {
    throw refuse('charge options: service charge flag is not a boolean', 'Choose whether this is a service charge for staff: on or off.');
  }
  const isServiceCharge = input.isServiceCharge === true;
  const same = await posStoreSetupRepo.findChargeOptionByKey(tx, actor.orgId, chargeKey(c.name));
  if (same) throw refuse(`charge options: "${c.name}" matches option ${same.id}`, `There is already a charge called "${same.name}".`);
  const all = await posStoreSetupRepo.listChargeOptions(tx, actor.orgId);
  const sortOrder = all.reduce((m, o) => Math.max(m, o.sortOrder), 0) + 10;
  let id: string;
  try {
    ({ id } = await posStoreSetupRepo.insertChargeOption(tx, { orgId: actor.orgId, name: c.name, amount: c.amount, perUnit: c.perUnit, valueType: c.valueType, percent: c.percent, isServiceCharge, sortOrder }));
  } catch (err) {
    if (constraintOf(err) === 'charge_options_org_name_unique') throw refuse('charge options: charge_options_org_name_unique', `There is already a charge called "${c.name}".`);
    throw err;
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'charge_option.created',
    storeId: null,
    entityId: id,
    before: null,
    after: { name: c.name, amount: c.amount, perUnit: c.perUnit, ...pct(c.percent), ...svc(isServiceCharge) },
    source: 'web',
  });
  return { id };
}

async function loadLocked(tx: Tx, actor: Actor, raw: unknown) {
  const id = uuidInput(raw, 'That charge');
  const row = await posStoreSetupRepo.getChargeOptionById(tx, actor.orgId, id, true);
  if (!row) throw gone(`charge options: option ${id} not in org`, 'charge');
  return row;
}

/**
 * T-727: the sentence when a SECOND active charge is marked as the griller. The org has one griller charge (the diner app's Add griller and the POS confirm read it);
 * to move the mark, turn it off on the other charge first.
 */
function anotherGriller(name: string): RefusalError {
  return refuse(`charge options: a second active griller charge (${name} already is)`, `${name} is already the griller charge. Turn that off first, then mark this one.`);
}

/**
 * Change the amount (and per unit) for EVERY store from now on: the 0287 trigger copies it onto each store row; each store that has it on gets a new snapshot.
 * T-727: the same Edit also sets whether this is THE griller charge (`isGriller`, absent = unchanged). The org has at most one ACTIVE griller charge.
 */
export async function updateChargeOption(
  tx: Tx,
  actor: Actor,
  input: { chargeOptionId: unknown; amount?: unknown; perUnit?: unknown; valueType?: unknown; percent?: unknown; isGriller?: unknown; isServiceCharge?: unknown },
): Promise<{ outcome: 'updated' | 'unchanged'; storesOn: number }> {
  await authorize(tx, actor, MASTER, {});
  const before = await loadLocked(tx, actor, input.chargeOptionId);
  // a tablet prices a charge from the kind it cached, so a new kind has to be a new charge
  if ((input.valueType === 'amount' || input.valueType === 'percent') && input.valueType !== before.valueType) {
    throw refuse(`charge options: ${before.id} kind ${before.valueType} to ${input.valueType}`, 'A charge keeps its kind, peso or percent. Make a new charge instead.');
  }
  const c = checkChargePreset({ name: before.name, amount: input.amount, percent: input.percent, valueType: input.valueType ?? before.valueType, perUnit: input.perUnit === undefined ? before.perUnit : input.perUnit });
  if (input.isGriller !== undefined && typeof input.isGriller !== 'boolean') throw refuse('charge options: griller flag is not a boolean', 'Choose whether this is the griller charge: on or off.');
  if (input.isServiceCharge !== undefined && typeof input.isServiceCharge !== 'boolean') {
    throw refuse('charge options: service charge flag is not a boolean', 'Choose whether this is a service charge for staff: on or off.');
  }
  const isGriller = input.isGriller === undefined ? before.isGriller : input.isGriller;
  const isServiceCharge = input.isServiceCharge === undefined ? before.isServiceCharge : input.isServiceCharge;
  const stores = await posStoreSetupRepo.storesWithChargeOn(tx, actor.orgId, before.id);
  const percentChanged = c.percent !== (before.percent ?? null);
  if (isGriller && c.valueType === 'percent') throw refuse('charge options: percent griller', 'The griller charge must be a peso amount, not a percent.');
  if (c.amount === before.amount && c.perUnit === before.perUnit && !percentChanged && isGriller === before.isGriller && isServiceCharge === before.isServiceCharge) return { outcome: 'unchanged', storesOn: stores.length };
  if (isGriller && !before.isGriller && before.status === 'active') {
    const other = await posStoreSetupRepo.findActiveGriller(tx, actor.orgId);
    if (other && other.id !== before.id) throw anotherGriller(other.name);
  }
  try {
    await posStoreSetupRepo.updateChargeOptionRow(tx, actor.orgId, before.id, { amount: c.amount, perUnit: c.perUnit, ...(percentChanged ? { percent: c.percent } : {}), isGriller, isServiceCharge });
  } catch (err) {
    if (constraintOf(err) === 'charge_options_one_griller_key') throw anotherGriller('Another charge');
    throw err;
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'charge_option.updated',
    storeId: null,
    entityId: before.id,
    before: { name: before.name, amount: before.amount, perUnit: before.perUnit, ...pct(before.percent), isGriller: before.isGriller, ...svc(before.isServiceCharge) },
    after: { name: before.name, amount: c.amount, perUnit: c.perUnit, ...pct(c.percent), isGriller, ...svc(isServiceCharge), storesOn: stores.length },
    source: 'web',
  });
  for (const storeId of stores) await bump(tx, actor.orgId, storeId);
  return { outcome: 'updated', storesOn: stores.length };
}

/** Retire is refused while any store has the charge switched on; bringing it back needs nothing (no store has it on after a retire). */
export async function setChargeOptionStatus(tx: Tx, actor: Actor, input: { chargeOptionId: unknown; status: unknown }): Promise<{ outcome: 'changed' | 'unchanged' }> {
  await authorize(tx, actor, MASTER, {});
  if (input.status !== 'active' && input.status !== 'retired') throw refuse(`charge options: unknown status ${String(input.status)}`, 'Choose active or retired.');
  const status = input.status;
  const before = await loadLocked(tx, actor, input.chargeOptionId);
  if (before.status === status) return { outcome: 'unchanged' };
  // a boolean, so the audit `action:` line below holds only dotted action names (t402-s1a scans for any quoted word on that line)
  const retiring = status === 'retired';
  if (retiring) {
    const on = (await posStoreSetupRepo.storesWithChargeOn(tx, actor.orgId, before.id)).length;
    if (on > 0) {
      throw refuse(
        `charge options: ${before.id} retire while on at ${on} store(s)`,
        `${before.name} is switched on at ${on} ${on === 1 ? 'store' : 'stores'}. Switch it off there first, then retire it.`,
      );
    }
  }
  try {
    await posStoreSetupRepo.updateChargeOptionRow(tx, actor.orgId, before.id, { status });
  } catch (err) {
    // T-727: bringing a griller charge back while another active charge is the griller
    if (constraintOf(err) === 'charge_options_one_griller_key') throw anotherGriller('Another charge');
    throw err;
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: retiring ? 'charge_option.retired' : 'charge_option.reactivated',
    storeId: null,
    entityId: before.id,
    before: { status: before.status },
    after: { status },
    source: 'web',
  });
  return { outcome: 'changed' };
}

/**
 * A store switches a charge on or off. On: the store's newest row for the option is switched on again, or a first row is made (the trigger fills its name,
 * amount and per unit from the option); a retired charge cannot be switched on. Off: the row is kept (past bills point at it) and the tablet stops showing it.
 * A repeat writes nothing.
 */
export async function setStoreCharge(tx: Tx, actor: Actor, input: { storeId: unknown; chargeOptionId: unknown; on: boolean }): Promise<{ outcome: 'on' | 'off' | 'unchanged'; name: string }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, STORE, { storeId });
  const optionId = uuidInput(input.chargeOptionId, 'That charge');
  const option = await posStoreSetupRepo.getChargeOptionById(tx, actor.orgId, optionId);
  if (!option) throw gone(`charge options: option ${optionId} not in org`, 'charge');
  const row = await posStoreSetupRepo.latestChargeSwitch(tx, actor.orgId, storeId, option.id);
  const isOn = row?.status === 'active';
  if (isOn === input.on) return { outcome: 'unchanged', name: option.name };
  if (input.on && option.status === 'retired') {
    throw refuse(`charge options: switch on retired ${option.id}`, `${option.name} is retired for all stores, so it cannot be switched on. Bring it back in the list above first.`);
  }
  let presetId: string;
  if (input.on && !row) {
    presetId = (
      await posStoreSetupRepo.insertChargeSwitch(tx, {
        orgId: actor.orgId,
        storeId,
        chargeOptionId: option.id,
        name: option.name,
        amount: money(option.amount),
        perUnit: option.perUnit,
        valueType: option.valueType,
        percent: option.percent ? decimal(option.percent, '5,2') : null,
        isServiceCharge: option.isServiceCharge,
        createdBy: actor.personId,
      })
    ).id;
  } else {
    presetId = row!.id;
    await posStoreSetupRepo.setChargeSwitchStatus(tx, actor.orgId, storeId, presetId, input.on ? 'active' : 'retired');
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: input.on ? 'pos.charge_preset_set' : 'pos.charge_preset_retired',
    storeId,
    entityId: presetId,
    before: input.on ? null : { name: option.name, amount: option.amount, perUnit: option.perUnit, ...pct(option.percent) },
    after: input.on ? { name: option.name, amount: option.amount, perUnit: option.perUnit, ...pct(option.percent), chargeOptionId: option.id } : null,
    source: 'web',
  });
  await bump(tx, actor.orgId, storeId);
  return { outcome: input.on ? 'on' : 'off', name: option.name };
}

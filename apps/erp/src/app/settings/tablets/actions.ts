'use server';

/**
 * Server actions for `/settings/tablets`. T-667 S5.
 *
 * Edit (T-766 S1, replaces the old Rename): see `editTabletAction` below. The pairing id and the new name are the ONLY identity read from the form; the tablet is loaded and `pair_pos_tablet` is authorized at THAT
 * tablet's store (never a store the form names) BEFORE the field rule is looked at, so someone who may not edit learns nothing.
 * Remove a tablet is `unpairPosTabletAction` (settings/pos-tablet/actions.ts), which also lands back here.
 */
import { authorize } from '@shareat/auth';
import { posTabletPairingsRepo, posV2Repo, refuse } from '@shareat/db';
import { renameStoreTablet, assertFieldRules, setMaxCashierSessions, setTabletPosEnabled, setTabletStockroomEnabled, setTerminalPrinter, switchClockOff, switchClockOn } from '@shareat/domain';
import { createFirestoreTerminalDriver } from '@shareat/sync-firestore';
import { TABLET_SETUP_RULES } from '@shareat/domain/field-rules';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { redirectWithFlash } from '../../../lib/flash';
import { withOrgPrincipal } from '../../expenses/lib';

const PAGE = '/settings/tablets';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** T-676 R7: save the store's "cashier tablets signed in at once". `setMaxCashierSessions` authorizes manage_store_settings at the store, judges the number and writes the audit row. */
export async function setCashierLimitAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  let ok: string;
  try {
    if (!UUID.test(storeId)) throw refuse(`setCashierLimitAction: store ${storeId} is not an id`, 'Pick a store.');
    const { limit } = await withOrgPrincipal(actor.orgId, (tx) => setMaxCashierSessions(tx, actor, { storeId, limit: /^[0-9]{1,2}$/.test(str(fd, 'limit')) ? parseInt(str(fd, 'limit'), 10) : null }));
    ok = `Up to ${limit} cashier ${limit === 1 ? 'tablet' : 'tablets'} can be signed in at once.`;
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(PAGE, {}, { ok });
}

/**
 * T-766 S1: the POS switch of one tablet (`pair_pos_tablet` at the tablet's own store; `setTabletPosEnabled` authorizes, writes, ends the open cashier sessions when it goes off, and audits).
 * The form carries the tablet and the value it should become (the switch is a submit button: the page renders the NEW value into a hidden field).
 */
export async function setTabletPosAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const pairingId = str(fd, 'pairingId');
  const enabled = str(fd, 'enabled') === 'on';
  let ok: string;
  try {
    if (!UUID.test(pairingId)) throw refuse(`setTabletPosAction: pairing ${pairingId} is not an id`, 'That tablet is not set up any more.');
    const r = await withOrgPrincipal(actor.orgId, (tx) => setTabletPosEnabled(tx, actor, { pairingId, enabled }));
    ok = r.enabled ? 'POS is on for that tablet.' : `POS is off for that tablet.${r.sessionsEnded > 0 ? ' Its cashier was signed out.' : ''}`;
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(PAGE, {}, { ok });
}

/** T-785 S3: the Stockroom switch of one tablet (`pair_pos_tablet` at the tablet's own store; `setTabletStockroomEnabled` authorizes, writes, ends the stockroom sign-in when it goes off, and audits). */
export async function setTabletStockroomAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const pairingId = str(fd, 'pairingId');
  const enabled = str(fd, 'enabled') === 'on';
  let ok: string;
  try {
    if (!UUID.test(pairingId)) throw refuse(`setTabletStockroomAction: pairing ${pairingId} is not an id`, 'That tablet is not set up any more.');
    const r = await withOrgPrincipal(actor.orgId, (tx) => setTabletStockroomEnabled(tx, actor, { pairingId, enabled }));
    ok = r.enabled ? 'Stockroom is on for that tablet.' : `Stockroom is off for that tablet.${r.sessionsEnded > 0 ? ' It was signed out.' : ''}`;
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(PAGE, {}, { ok });
}

/**
 * T-766 S2: the Clock switch of one tablet. `switchClockOn` / `switchClockOff` authorize `provision_clock_terminal` at the tablet's OWN store, write, and audit. ⛔ Nothing about the clock terminal's token is
 * returned or flashed here: `switchClockOn` drops it, and this action only ever words "Clock is on" or "Clock is off".
 */
export async function setTabletClockAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const pairingId = str(fd, 'pairingId');
  const enabled = str(fd, 'enabled') === 'on';
  let ok: string;
  try {
    if (!UUID.test(pairingId)) throw refuse(`setTabletClockAction: pairing ${pairingId} is not an id`, 'That tablet is not set up any more.');
    await withOrgPrincipal(actor.orgId, (tx) => (enabled ? switchClockOn(tx, actor, createFirestoreTerminalDriver(), { pairingId }) : switchClockOff(tx, actor, createFirestoreTerminalDriver(), { pairingId })));
    ok = enabled ? 'Clock is on for that tablet. Open Clock on it to start.' : 'Clock is off for that tablet.';
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(PAGE, {}, { ok });
}

/**
 * T-766 S1: ONE Edit per tablet - the name and the printer paper saved together, all or nothing (one transaction: if the paper is refused, the rename is not kept). The tablet is loaded and
 * `pair_pos_tablet` is authorized at ITS store before the form's own rules are looked at; both domain calls authorize again and own their sentences and audit rows.
 */
export async function editTabletAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const pairingId = str(fd, 'pairingId');
  let ok: string;
  try {
    const row = UUID.test(pairingId) ? await withOrgPrincipal(actor.orgId, (tx) => posTabletPairingsRepo.getById(tx, actor.orgId, pairingId)) : undefined;
    if (!row) throw refuse(`editTabletAction: pairing ${pairingId} not in org`, 'That tablet is not set up any more.');
    await withOrgPrincipal(actor.orgId, (tx) => authorize(tx, actor, 'pair_pos_tablet', { storeId: row.storeId }));
    assertFieldRules(TABLET_SETUP_RULES, fd);
    const paperSent = fd.has('paperSent');
    const label = await withOrgPrincipal(actor.orgId, async (tx) => {
      const renamed = await renameStoreTablet(tx, actor, { pairingId, label: str(fd, 'label') });
      // The register is THIS tablet's own (read from the pairing), never an id the form names.
      const till = paperSent ? await posV2Repo.getTerminalForPairing(tx, actor.orgId, row.storeId, pairingId) : undefined;
      if (till) {
        await setTerminalPrinter(tx, actor, { storeId: row.storeId, terminalId: till.id, receiptCopies: Number(str(fd, 'receiptCopies')), autoPrintReceipt: str(fd, 'autoPrintReceipt') === 'on', ...(fd.has('autoPrintTableCodeSent') ? { autoPrintTableCode: str(fd, 'autoPrintTableCode') === 'on' } : {}) });
      }
      return renamed.label;
    });
    ok = `Saved ${label}.`;
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(PAGE, {}, { ok });
}

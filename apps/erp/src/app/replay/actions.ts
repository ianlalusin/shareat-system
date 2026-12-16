'use server';

/**
 * Server actions for `/replay`. T-725. The gate (`run_legacy_replay`), every rule and every refusal sentence live in the domain (`replayRun`, `wipeReplay`); an action reads the form, calls once and
 * redirects AFTER its `try`. v1 is only ever READ, through the key already on the server (`V1_ERP_FIRESTORE_KEY_PATH`).
 */
import { DEFAULT_REPLAY_KINDS, REPLAY_KINDS, checkV1Drift, dismissDrift, liveV1ErpDocLister, liveLoyaltyReader, liveV1PhotoReader, livePorts, replayRun, setVerifyOldBills, wipeReplay, type DriftReport, type ReplayCounts } from '@shareat/domain';
import { toBusinessDate } from '@shareat/core/datetime';
import { withActorPrincipal } from '../expenses/lib';
import { revalidatePath } from 'next/cache';
import { requireActor } from '../../lib/session';
import { actionErrorMessage, errorMessage } from '../../lib/constraint-messages';
import { redirectWithFlash, type Nav } from '../../lib/flash';

const PAGE = '/replay';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** The range the person was looking at, so the match shows what was just run (the flash helper keeps only well-formed values). */
function nav(fd: FormData): Nav {
  const out: Nav = {};
  for (const k of ['from', 'to'] as const) if (str(fd, k)) out[k] = str(fd, k);
  return out;
}

function sentence(verb: string, c: ReplayCounts): string {
  const parts = [`${c.seen} ${c.seen === 1 ? 'record' : 'records'} read`];
  if (verb === 'replay') parts.push(`${c.landed} landed`, `${c.refused} refused`, `${c.alreadyLanded} already there`);
  else parts.push(`${c.wiped} wiped`);
  if (c.changedInV1 > 0) parts.push(`${c.changedInV1} changed in v1`);
  if (c.errors > 0) parts.push(`${c.errors} stopped on an error: ${c.errorNotes[0] ?? ''}`);
  return `${verb === 'replay' ? 'Replay' : 'Wipe'} done: ${parts.join(', ')}.`;
}

async function run(fd: FormData, mode: 'replay' | 'wipe'): Promise<{ ok: string } | { error: string }> {
  const actor = await requireActor(PAGE);
  let flash: { ok: string } | { error: string };
  try {
    const lister = liveV1ErpDocLister();
    if (!lister) throw new Error('The old ERP is not connected on this server (V1_ERP_FIRESTORE_KEY_PATH is not set), so there is nothing to read.');
    const input = {
      orgId: actor.orgId,
      operatorId: actor.personId,
      kinds: mode === 'replay' ? [...DEFAULT_REPLAY_KINDS] : Object.keys(REPLAY_KINDS), // the button replays sales days only; a wipe still takes back every kind the replay made
      from: str(fd, 'from'),
      to: str(fd, 'to'),
    };
    const photos = await liveV1PhotoReader(); // local only: undefined without CAPTURE_ERP_SA_KEY_FILE, then invoices land without photos and say so
    const loyalty = liveLoyaltyReader(); // null without V1_POS_FIRESTORE_KEY_PATH (or its file): the loyalty kinds then refuse, naming the variable
    const ports = livePorts({ lister, ctx: { ...(photos ? { photos } : {}), ...(loyalty ? { loyaltyReader: loyalty.reader } : {}) } });
    const r = mode === 'replay' ? await replayRun(input, ports) : await wipeReplay(input, ports);
    flash = r.status === 'succeeded' ? { ok: sentence(mode, r.counts) } : { error: sentence(mode, r.counts) };
  } catch (err) {
    flash = { error: errorMessage(err) };
  }
  revalidatePath(PAGE);
  return flash;
}

export async function replayAction(fd: FormData): Promise<void> {
  return await redirectWithFlash(PAGE, nav(fd), await run(fd, 'replay'));
}

export async function wipeAction(fd: FormData): Promise<void> {
  return await redirectWithFlash(PAGE, nav(fd), await run(fd, 'wipe'));
}

/** Ian's Verify old bills switch (T-732, ruling Q1). The gate (`run_legacy_replay`) and the audit row live in the domain. */
export async function setVerifyOldBillsAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  let flash: { ok: string } | { error: string };
  try {
    const on = str(fd, 'on') === 'on';
    const r = await withActorPrincipal(actor.orgId, actor.personId, (tx) => setVerifyOldBills(tx, actor, on));
    flash = { ok: r.changed ? `Verify old bills is now ${on ? 'ON' : 'OFF'}.` : `Verify old bills was already ${on ? 'ON' : 'OFF'}.` };
  } catch (err) {
    flash = { error: errorMessage(err) };
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, nav(fd), flash);
}

function driftSentence(r: DriftReport): string {
  const found = r.added + r.edited + r.deleted;
  const parts = [`${r.stores} ${r.stores === 1 ? 'store' : 'stores'} compared`, `${r.reads} v1 ${r.reads === 1 ? 'record' : 'records'} read`];
  parts.push(found === 0 ? 'nothing changed in v1' : `${r.added} added, ${r.edited} edited, ${r.deleted} deleted in v1`);
  if (r.cleared > 0) parts.push(`${r.cleared} cleared`);
  if (r.errors.length > 0) parts.push(`${r.errors.length} could not be read: ${r.errors[0]!.storeName} ${r.errors[0]!.message}`);
  return `Check done: ${parts.join(', ')}.`;
}

/** "Check now" (T-735): compares v1 with what the replay copied. Reads v1, writes only the findings; lands and posts nothing. Gate (`run_legacy_replay`) and every rule live in the domain. */
export async function checkDriftAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  let flash: { ok: string } | { error: string };
  try {
    const lister = liveV1ErpDocLister();
    if (!lister) throw new Error('The old ERP is not connected on this server (V1_ERP_FIRESTORE_KEY_PATH is not set), so there is nothing to read.');
    const loyalty = liveLoyaltyReader();
    const r = await checkV1Drift(actor, { today: toBusinessDate() }, { lister, ...(loyalty ? { ctx: { loyaltyReader: loyalty.reader } } : {}) });
    flash = r.errors.length > 0 ? { error: driftSentence(r) } : { ok: driftSentence(r) };
  } catch (err) {
    flash = { error: actionErrorMessage(err, 'checkDriftAction') };
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, nav(fd), flash);
}

/** Sets aside one finding about a record deleted in v1, with a reason. Only deleted ones; audited in the domain. */
export async function dismissDriftAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  let flash: { ok: string } | { error: string };
  try {
    await withActorPrincipal(actor.orgId, actor.personId, (tx) => dismissDrift(tx, actor, { driftId: str(fd, 'driftId'), reason: str(fd, 'reason') }));
    flash = { ok: 'Set aside. The reason is in the audit log.' };
  } catch (err) {
    flash = { error: actionErrorMessage(err, 'dismissDriftAction') };
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, nav(fd), flash);
}

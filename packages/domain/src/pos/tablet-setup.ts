/**
 * T-667 S3 - guided set-up of a store tablet (Cashier job). docs/tasks/667 spec, S3 and the amendment "a set-up tablet stays set up".
 *
 * One transaction does everything a manager used to do on three screens: set up the tablet (`pairPosTablet`, which authorizes and owns the
 * pairing rules) and give it its cash register - the replaced tablet's register, else the store's only free one, else the next number. If
 * any step refuses, nothing is written (the caller's transaction rolls back).
 *
 * ⛔ Order, and why:
 *  1. `authorize` `pair_pos_tablet` at the STORE first: someone who may not set up learns nothing (not the live tablet's name, not the rule).
 *  2. A browser whose cookie names a LIVE tablet is refused (Ian, 30 Nov 2026: "when a tablet is set up hide the set up tablet screen. needs
 *     unpair the tablet to release it and re set up"). The page hides the form; this is the server-side refusal, so a forged POST fails too.
 *  3. Replacing a live tablet needs its name retyped, compared with the label the SERVER loads (never one from the form).
 *  4. `pairPosTablet`, then the register.
 */
import { auditLogRepo, lobbyRepo, posTabletPairingsRepo, posV1Repo, posV2Repo, type Tx } from '@shareat/db';
import { authorize, pairPosTablet, resolvePosTabletState, type Actor } from '@shareat/auth';
import { refuse } from '../shared/refusal';
import { createTerminal, linkTerminal } from './terminals';

const CAPABILITY = 'pair_pos_tablet' as const;
const MAX_REGISTER_NO = 99;

const fold = (s: string): string => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** The sentence shown on `/tablet-setup` (and refused with) when this browser is already a live tablet. One place, so the page and the rule never differ. */
export function tabletAlreadySetUpSentence(storeName: string, label: string): string {
  return `This tablet is set up as ${storeName} · ${label}. To set it up again, remove it on the Tablets page (any device) first.`;
}

type TillState = { id: string; terminalNo: number; pairingId: string | null; tabletGone: boolean };

/**
 * Which cash register a newly set-up cashier tablet gets: the replaced tablet's (the receipt series continues), else the store's only free
 * one, else the next number. `id` is null when a register must be created. Pure, so the screen's preview and the write cannot disagree.
 */
export function pickRegister(tills: readonly TillState[], replacedPairingId: string | null): { id: string | null; terminalNo: number } {
  const inherited = replacedPairingId ? tills.find((t) => t.pairingId === replacedPairingId) : undefined;
  if (inherited) return { id: inherited.id, terminalNo: inherited.terminalNo };
  const free = tills.filter((t) => t.tabletGone);
  if (free.length === 1) return { id: free[0]!.id, terminalNo: free[0]!.terminalNo };
  return { id: null, terminalNo: tills.reduce((m, t) => Math.max(m, t.terminalNo), 0) + 1 };
}

/** What the set-up screen tells the person before the button: the store's live tablet (if any) and the register this tablet would get. */
export async function previewTabletSetup(tx: Tx, actor: Actor, input: { storeId: string }): Promise<{ liveLabel: string | null; registerNo: number }> {
  await authorize(tx, actor, CAPABILITY, { storeId: input.storeId });
  const live = (await posTabletPairingsRepo.listForStores(tx, actor.orgId, [input.storeId])).find((r) => !r.revokedAt);
  const tills = await posV2Repo.listTillsWithTabletState(tx, actor.orgId, input.storeId);
  return { liveLabel: live?.label ?? null, registerNo: pickRegister(tills, live?.id ?? null).terminalNo };
}

export interface SetUpStoreTabletInput {
  readonly storeId: string;
  readonly label: string;
  /** This browser's tablet cookie value, if it has one. A live one means set-up is refused. */
  readonly deviceToken: string | null;
  /** What was typed to confirm replacing the store's live tablet (required only when the store has one). */
  readonly replaceConfirm: string;
}

export interface SetUpStoreTabletResult {
  readonly pairingId: string;
  readonly token: string;
  readonly storeName: string;
  readonly replaced: { id: string; label: string } | null;
  readonly terminalId: string;
  readonly terminalNo: number;
}

export async function setUpStoreTablet(tx: Tx, actor: Actor, input: SetUpStoreTabletInput): Promise<SetUpStoreTabletResult> {
  await authorize(tx, actor, CAPABILITY, { storeId: input.storeId });

  const device = await resolvePosTabletState(tx, input.deviceToken);
  if (device?.kind === 'live') {
    const storeName = await lobbyRepo.getStoreName(tx, device.pairing.orgId, device.pairing.storeId);
    throw refuse(
      `setUpStoreTablet: this browser is already live tablet ${device.pairing.pairingId}`,
      tabletAlreadySetUpSentence(storeName ?? 'a store', device.pairing.label),
    );
  }

  // Audit LOW (S3): lock the STORE row first, exactly as `pairPosTablet` does, so two set-ups of one store queue here and the second reads the
  // first one's tablet for the retype check (it used to read the live tablet before the lock and could miss one that was just made).
  const lockedStore = await posV1Repo.lockStoreForUpdate(tx, actor.orgId, input.storeId);
  if (!lockedStore) throw refuse(`setUpStoreTablet: store ${input.storeId} not in org`, 'That store was not found.');

  const live = await posTabletPairingsRepo.getLiveForStoreForUpdate(tx, actor.orgId, input.storeId);
  if (live && (fold(input.replaceConfirm) === '' || fold(input.replaceConfirm) !== fold(live.label))) {
    throw refuse(
      `setUpStoreTablet: replace confirm does not match live tablet ${live.id}`,
      `This store already has a tablet, "${live.label}". Type its name exactly to replace it.`,
    );
  }

  const paired = await pairPosTablet(tx, actor, { storeId: input.storeId, label: input.label, previousToken: input.deviceToken });

  const tills = await posV2Repo.listTillsWithTabletState(tx, actor.orgId, input.storeId);
  const pick = pickRegister(tills, paired.replaced?.id ?? null);
  if (pick.terminalNo > MAX_REGISTER_NO) {
    throw refuse(`setUpStoreTablet: store ${input.storeId} has no free cash register number`, 'This store has no free cash register number left. Ask an administrator.');
  }
  const terminalNo = pick.terminalNo;
  const terminalId = pick.id ?? (await createTerminal(tx, actor, { storeId: input.storeId, terminalNo })).terminalId;
  await linkTerminal(tx, actor, { storeId: input.storeId, terminalId, pairingId: paired.pairingId });

  return { pairingId: paired.pairingId, token: paired.token, storeName: paired.storeName, replaced: paired.replaced, terminalId, terminalNo };
}

const LABEL_MAX = 60;

/**
 * T-667 S5 - rename a tablet from the Tablets page. `pair_pos_tablet` at the tablet's OWN store (loaded here, never taken from the form), a live tablet only,
 * the same 1 to 60 character rule as set-up. Nothing else about the tablet changes: its cookie, register and history stay. Audited `pos_tablet.renamed`.
 */
export async function renameStoreTablet(tx: Tx, actor: Actor, input: { pairingId: string; label: string }): Promise<{ pairingId: string; label: string }> {
  const row = await posTabletPairingsRepo.getByIdForUpdate(tx, actor.orgId, input.pairingId);
  if (!row) throw refuse(`renameStoreTablet: pairing ${input.pairingId} not in org`, 'That tablet is not set up any more.');
  await authorize(tx, actor, CAPABILITY, { storeId: row.storeId });
  if (row.revokedAt) throw refuse(`renameStoreTablet: pairing ${row.id} already revoked`, 'That tablet is not set up any more.');
  const label = input.label.trim().replace(/\s+/g, ' ');
  if (label.length === 0 || label.length > LABEL_MAX) {
    throw refuse('renameStoreTablet: label empty or too long', `Give the tablet a name of 1 to ${LABEL_MAX} characters, like "Counter 1".`);
  }
  if (label === row.label) return { pairingId: row.id, label };
  if (!(await posTabletPairingsRepo.rename(tx, actor.orgId, row.id, label))) {
    throw refuse(`renameStoreTablet: pairing ${row.id} changed under the rename`, 'That tablet is not set up any more.');
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'pos_tablet.renamed',
    storeId: row.storeId,
    entityId: row.id,
    before: { label: row.label },
    after: { label },
    source: 'web',
  });
  return { pairingId: row.id, label };
}

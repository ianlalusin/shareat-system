/**
 * T-667 S3 - guided set-up of a store tablet (Cashier job). docs/tasks/667 spec, S3 and the amendment "a set-up tablet stays set up".
 *
 * One transaction does everything a manager used to do on three screens: set up the tablet (`pairPosTablet`, which authorizes and owns the
 * pairing rules) and give it its cash register - the replaced tablet's register, else a NEW one (T-676 R2: the next number, never an orphan). If
 * any step refuses, nothing is written (the caller's transaction rolls back).
 * T-676 R1/R2: a store has SEVERAL Cashier tablets. The default is ADD another tablet; REPLACING one is chosen by naming it and retyping its name.
 *
 * ⛔ Order, and why:
 *  1. `authorize` `pair_pos_tablet` at the STORE first: someone who may not set up learns nothing (not the live tablet's name, not the rule).
 *  2. A browser whose cookie names a LIVE tablet is refused (Ian, 30 Nov 2026: "when a tablet is set up hide the set up tablet screen. needs
 *     unpair the tablet to release it and re set up"). The page hides the form; this is the server-side refusal, so a forged POST fails too.
 *  3. Replacing a live tablet is chosen by its id and needs its name retyped, compared with the label the SERVER loads (never one from the form). Adding needs no retype.
 *  4. `pairPosTablet`, then the register.
 */
import { auditLogRepo, clockTerminalsRepo, lobbyRepo, posTabletPairingsRepo, posV1Repo, posV2Repo, type Tx } from '@shareat/db';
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
 * Which cash register a newly set-up cashier tablet gets: the replaced tablet's (the receipt series continues), else a NEW one - the next number (T-676 R2: a free till
 * left by a removed tablet is never picked up silently; with several tablets per store "the only free till" is a guess). `id` is null when a register must be created.
 * Pure, so the screen's preview and the write cannot disagree.
 */
export function pickRegister(tills: readonly TillState[], replacedPairingId: string | null): { id: string | null; terminalNo: number } {
  const inherited = replacedPairingId ? tills.find((t) => t.pairingId === replacedPairingId) : undefined;
  if (inherited) return { id: inherited.id, terminalNo: inherited.terminalNo };
  return { id: null, terminalNo: tills.reduce((m, t) => Math.max(m, t.terminalNo), 0) + 1 };
}

export interface TabletSetupPreview {
  /** The store's live tablets: each may be replaced, and `registerNo` is the cash register the replacement would keep. */
  readonly liveTablets: { id: string; label: string; registerNo: number | null }[];
  /** The cash register a NEW (added) tablet would get. */
  readonly newRegisterNo: number;
}

/** What the set-up screen tells the person before the button: the store's live tablets and the register an added tablet would get. */
export async function previewTabletSetup(tx: Tx, actor: Actor, input: { storeId: string }): Promise<TabletSetupPreview> {
  await authorize(tx, actor, CAPABILITY, { storeId: input.storeId });
  const live = (await posTabletPairingsRepo.listForStores(tx, actor.orgId, [input.storeId])).filter((r) => !r.revokedAt).reverse();
  const tills = await posV2Repo.listTillsWithTabletState(tx, actor.orgId, input.storeId);
  return {
    liveTablets: live.map((r) => ({ id: r.id, label: r.label, registerNo: tills.find((t) => t.pairingId === r.id)?.terminalNo ?? null })),
    newRegisterNo: pickRegister(tills, null).terminalNo,
  };
}

export interface SetUpStoreTabletInput {
  readonly storeId: string;
  readonly label: string;
  /** This browser's tablet cookie value, if it has one. A live one means set-up is refused. */
  readonly deviceToken: string | null;
  /** T-676 R2: the live tablet of this store the new one replaces. Null/absent = ADD another tablet (the default). */
  readonly replacePairingId?: string | null;
  /** What was typed to confirm replacing that tablet (required only when `replacePairingId` is set). */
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

  const replaceId = input.replacePairingId ? input.replacePairingId : null;
  if (replaceId) {
    const live = (await posTabletPairingsRepo.listLiveForStoreForUpdate(tx, actor.orgId, input.storeId)).find((r) => r.id === replaceId);
    if (!live) throw refuse(`setUpStoreTablet: ${replaceId} is not a live tablet of store ${input.storeId}`, 'The tablet to replace is not set up at this store any more.');
    if (fold(input.replaceConfirm) === '' || fold(input.replaceConfirm) !== fold(live.label)) {
      throw refuse(`setUpStoreTablet: replace confirm does not match live tablet ${live.id}`, `Type the tablet's name exactly ("${live.label}") to replace it.`);
    }
  }

  const paired = await pairPosTablet(tx, actor, { storeId: input.storeId, label: input.label, previousToken: input.deviceToken, replacePairingId: replaceId });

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
 * the same 1 to 60 character rule as set-up. Nothing else about the tablet changes: its cookie, register and history stay. Audited `pos_tablet.renamed`. T-766 S2: also renames the tablet's live clock terminal (audited `clock_terminal.renamed`).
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
  if (await posTabletPairingsRepo.liveLabelTaken(tx, actor.orgId, row.storeId, label, row.id)) {
    throw refuse(`renameStoreTablet: label "${label}" is taken at store ${row.storeId}`, `This store already has a tablet called "${label}". Give this one another name.`);
  }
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
  // T-766 S2: the tablet's live clock terminal (if its Clock is on) carries the same name, in the same transaction.
  const clock = await clockTerminalsRepo.renameLiveForPairing(tx, actor.orgId, row.id, label);
  if (clock) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'clock_terminal.renamed',
      storeId: clock.storeId,
      entityId: clock.id,
      before: { label: clock.before },
      after: { label },
      source: 'web',
    });
  }
  return { pairingId: row.id, label };
}

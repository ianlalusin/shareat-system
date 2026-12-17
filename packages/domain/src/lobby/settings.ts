/**
 * T-741 S1 - the ERP door for the store's lobby check-in record: on, paused, most waiting parties, birthday songs, discount claims. docs/tasks/741-erp-doors-lobby-limits-reasons.md S1.
 *
 * Same shape as `setStoreDinerApp` (T-727): `authorize(manage_customer_app)` at the store FIRST, then the input is judged, then the write, audited in the same transaction.
 * The POS Pause/Resume (`setPausedCore`, `record_sale`) is a separate door onto the same `paused` column and is not touched here.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, lobbyRepo, type Tx } from '@shareat/db';
import { uuidInput } from '../pos/shared';
import { refuse } from '../shared/refusal';
import { assertFieldRules } from '../shared/field-rules-assert';
import { SETTINGS_LOBBY_RULES } from '../field-rules/settings';

const CAPABILITY = 'manage_customer_app' as const;

/** What a store with no `lobby_stores` row behaves as: the column defaults (migration 0215). */
export const LOBBY_SETTINGS_DEFAULTS = { enabled: false, paused: false, maxLiveEntries: 60, birthdayEnabled: true, claimsEnabled: true } as const;

export interface LobbySettings {
  readonly enabled: boolean;
  readonly paused: boolean;
  readonly maxLiveEntries: number;
  readonly birthdayEnabled: boolean;
  readonly claimsEnabled: boolean;
}

export interface LobbySettingsView extends LobbySettings {
  /** False when the store has no row yet: the values above are the defaults. */
  readonly hasRow: boolean;
}

/** The store's lobby record, or the defaults when it has none. */
export async function getLobbySettings(tx: Tx, actor: Actor, input: { storeId: unknown }): Promise<LobbySettingsView> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const row = await lobbyRepo.getLobbyStore(tx, actor.orgId, storeId, 0, false);
  if (!row) return { ...LOBBY_SETTINGS_DEFAULTS, hasRow: false };
  return { enabled: row.enabled, paused: row.paused, maxLiveEntries: row.maxLiveEntries, birthdayEnabled: row.birthdayEnabled, claimsEnabled: row.claimsEnabled, hasRow: true };
}

function switchInput(raw: unknown): boolean {
  if (typeof raw !== 'boolean') throw refuse('lobby: settings switch is not a boolean', 'Choose on or off.');
  return raw;
}

function maxLiveInput(raw: unknown): number {
  const typed = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw : '';
  return Number(assertFieldRules(SETTINGS_LOBBY_RULES, { maxLiveEntries: typed }).maxLiveEntries);
}

const KEYS = ['enabled', 'paused', 'maxLiveEntries', 'birthdayEnabled', 'claimsEnabled'] as const;

/**
 * `original` is what the form showed when it loaded. A key whose submitted value equals its original was not touched by the user, so it is left as the locked row has it
 * (the POS Pause button writes `paused` too: a stale copy must not undo it). No `original`, or a key missing from it, means the key counts as touched (all keys, as before).
 * Every submitted value is judged either way.
 */
export async function setLobbySettings(
  tx: Tx,
  actor: Actor,
  input: { storeId: unknown; enabled: unknown; paused: unknown; maxLiveEntries: unknown; birthdayEnabled: unknown; claimsEnabled: unknown; original?: Partial<Record<(typeof KEYS)[number], unknown>> },
): Promise<{ outcome: 'changed' | 'unchanged' }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const next: LobbySettings = {
    enabled: switchInput(input.enabled),
    paused: switchInput(input.paused),
    maxLiveEntries: maxLiveInput(input.maxLiveEntries),
    birthdayEnabled: switchInput(input.birthdayEnabled),
    claimsEnabled: switchInput(input.claimsEnabled),
  };
  await lobbyRepo.ensureLobbyStoreRow(tx, actor.orgId, storeId);
  const row = await lobbyRepo.getLobbyStore(tx, actor.orgId, storeId, 0, true);
  if (!row) throw refuse('lobby: settings row missing after ensure', 'That store has no lobby record.');
  const orig = input.original;
  const touched = KEYS.filter((k) => orig?.[k] === undefined || (k === 'maxLiveEntries' ? Number(orig[k]) : orig[k]) !== next[k]);
  const changed = touched.filter((k) => row[k] !== next[k]);
  if (changed.length === 0) return { outcome: 'unchanged' };
  await lobbyRepo.updateLobbySettings(tx, actor.orgId, storeId, Object.fromEntries(changed.map((k) => [k, next[k]])));
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const k of changed) {
    before[k] = row[k];
    after[k] = next[k];
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'lobby.settings_set',
    storeId,
    entityId: storeId,
    before,
    after,
    source: 'web',
  });
  return { outcome: 'changed' };
}

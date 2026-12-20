/**
 * The Facebook pages the inbox answers for. T-654 S1 (docs/tasks/654-social-inbox-and-sold-out.md).
 *
 * Connect and edit take a transaction RUNNER, not a transaction: they open one to authorize and validate, close it, ask Facebook (no transaction is open across the network), and
 * open another to write. Every function is gated by `authorize(... 'manage_social_channels')` as its FIRST statement (admin and super admin, org scope), BEFORE any field check.
 * Every write is audited against its own entity, and no audit row, message or return value ever holds a secret: only the page, the store and WHICH secrets were replaced.
 *
 *  - The page token, the app secret and the verify token are encrypted (AES-256-GCM, master key from the server env, the same scheme as the AI hub's keys) before they reach the
 *    repo. Each ciphertext is bound to its organisation, channel and field: a copy in another row, or another field, fails to open.
 *  - Nothing here returns a secret to a caller. The screen shows "set / not set"; the only code that opens a ciphertext is `openChannelSecrets`, inside this folder.
 */
import { randomUUID } from 'node:crypto';
import { logger } from '@shareat/core/logger';
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, socialRepo, type Tx } from '@shareat/db';
import { decryptSecret, encryptSecret } from '@shareat/ai';
import { masterKeyOf, requireMasterKey, type HubDeps, type TxRunner } from '../ai/shared';
import { SOCIAL_CHANNEL_COPY_RULES, SOCIAL_CHANNEL_EDIT_RULES, SOCIAL_CHANNEL_RULES } from '../field-rules/social';
import { assertFieldRules } from '../shared/field-rules-assert';
import { fetchHttpClient } from '@shareat/ai';
import { gone, refuse } from '../shared/refusal';
import { fetchPageIdForToken, type PageIdResult } from './meta';

export const PAGE_CANNOT_BE_CONNECTED = 'This page cannot be connected.';

export type SecretField = 'page_token' | 'app_secret' | 'verify_token';

/** What an envelope is bound to. */
export function secretContext(orgId: string, channelId: string, field: SecretField): string {
  return `shareat-social:${orgId}:${channelId}:${field}`;
}

export interface SocialChannelView extends socialRepo.ChannelView {
  /** Always true once a channel exists (the columns are NOT NULL); the screen says "set". The values themselves are never returned. */
  readonly secretsSet: true;
}

export async function listSocialChannels(tx: Tx, actor: Actor): Promise<SocialChannelView[]> {
  await authorize(tx, actor, 'manage_social_channels', {});
  return (await socialRepo.listChannels(tx, actor.orgId)).map((c) => ({ ...c, secretsSet: true as const }));
}

/** The sentence for each way the page check can fail. Plain words; nothing from Meta's reply text, never a token. Page ids and Meta's numeric codes are not secret. */
function pageCheckSentence(r: Exclude<PageIdResult, { ok: true }>): string {
  if (r.kind === 'unreachable') return `Our server could not reach Facebook (reason: ${r.reason}). Nothing was saved. Tell whoever looks after the system.`;
  if (r.kind === 'refused') return `Facebook refused this token (error ${r.code ?? r.status}${r.subcode !== undefined ? `/${r.subcode}` : ''}). Generate a new token for this page in Meta and paste it again.`;
  return 'Facebook sent an answer we could not read. Nothing was saved. Try again in a minute.';
}

/** Asks Facebook which page a token belongs to; refuses unless it is `pageId`, and says which way it failed. Called with NO transaction open. */
async function assertTokenOwnsPage(deps: HubDeps, token: string, pageId: string): Promise<void> {
  const r = await fetchPageIdForToken(deps.http ?? fetchHttpClient, token);
  if (!r.ok) throw refuse(`social: page check failed (${r.kind})`, pageCheckSentence(r));
  if (r.pageId !== pageId) {
    throw refuse('social: the page token does not belong to the page id', `This token belongs to another Facebook page (id ${r.pageId}). Paste the token made for page ${pageId}.`);
  }
}

/** Whether a further page can be connected with the page's own facts only: true when the org has an active channel to copy the Meta app's secrets from (T-665 S0). */
export async function canCopyAppSecrets(tx: Tx, actor: Actor): Promise<boolean> {
  await authorize(tx, actor, 'manage_social_channels', {});
  return (await socialRepo.oldestActiveChannel(tx, actor.orgId)) !== null;
}

/**
 * T-665 S0. `appSecret` and `verifyToken` are optional TOGETHER: leave both blank to copy them, server-side, from the org's oldest active channel (the Meta app has one secret and
 * one verify token for every page). Typing only one of them is refused by the full field rules (the other is then missing). With nothing to copy from, both are required (the first page of an org).
 */
export async function connectSocialChannel(
  run: TxRunner,
  actor: Actor,
  input: { storeId: string; pageId: string; pageName: string; pageToken: string; appSecret?: string; verifyToken?: string },
  deps: HubDeps = {},
): Promise<{ channelId: string }> {
  const secretTyped = (input.appSecret ?? '') !== '' || (input.verifyToken ?? '') !== '';
  // 1. authorize and validate, then close the transaction before the network is touched
  const { v, store, master, copyFrom } = await run(async (tx) => {
    await authorize(tx, actor, 'manage_social_channels', {});
    const copyFrom = secretTyped ? null : await socialRepo.oldestActiveChannel(tx, actor.orgId);
    const v = copyFrom
      ? assertFieldRules(SOCIAL_CHANNEL_COPY_RULES, { pageId: input.pageId, pageName: input.pageName, pageToken: input.pageToken })
      : assertFieldRules(SOCIAL_CHANNEL_RULES, { pageId: input.pageId, pageName: input.pageName, pageToken: input.pageToken, appSecret: input.appSecret ?? '', verifyToken: input.verifyToken ?? '' });
    const store = await socialRepo.storeInOrg(tx, actor.orgId, input.storeId);
    if (!store) throw gone(`social: store ${input.storeId.slice(0, 40)} not in org`, 'store');
    return { v, store, master: requireMasterKey(deps), copyFrom };
  });
  // 2. the token must be THIS page's own: asked of Facebook first, so nobody can probe which page ids are connected here or elsewhere without holding the page's token
  await assertTokenOwnsPage(deps, v.pageToken ?? '', v.pageId ?? '');
  // 3. write
  return run(async (tx) => {
    await authorize(tx, actor, 'manage_social_channels', {});
    if (await socialRepo.pageIdTaken(tx, 'facebook', v.pageId ?? '')) {
      // the same sentence whoever holds the page: it does not say the page exists elsewhere
      throw refuse('social: the page id is not available', PAGE_CANNOT_BE_CONNECTED);
    }
    // ⛔ the copy: opened and re-sealed here, in memory; never returned, never logged, never audited (the audit names only the source page)
    let appSecret = (v as { appSecret?: string | null }).appSecret ?? '';
    let verifyToken = (v as { verifyToken?: string | null }).verifyToken ?? '';
    if (copyFrom) {
      const src = await openChannelSecrets(tx, actor.orgId, copyFrom.id, deps);
      if (!src) throw refuse('social: the source channel secrets cannot be opened', 'The secrets of the page they would be copied from cannot be opened. Edit that page and type its app secret and verify token again, or tell whoever looks after the system.');
      appSecret = src.appSecret;
      verifyToken = src.verifyToken;
    }
    const channelId = randomUUID();
    let saved: { id: string };
    try {
      saved = await socialRepo.insertChannel(tx, {
        id: channelId,
        orgId: actor.orgId,
        storeId: store.id,
        platform: 'facebook',
        externalPageId: v.pageId ?? '',
        pageName: v.pageName ?? '',
        pageTokenEnc: encryptSecret(v.pageToken ?? '', master, secretContext(actor.orgId, channelId, 'page_token')),
        appSecretEnc: encryptSecret(appSecret, master, secretContext(actor.orgId, channelId, 'app_secret')),
        verifyTokenEnc: encryptSecret(verifyToken, master, secretContext(actor.orgId, channelId, 'verify_token')),
        createdBy: actor.personId,
      });
    } catch {
      // ⛔ not the driver's error: its message carries the query and its parameters (the ciphertexts), and error text reaches a log and a screen
      throw refuse('social: saving the channel failed', 'The page could not be saved just now. Try again; if it keeps failing, tell whoever looks after the system.');
    }
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'social_channel.connected',
      storeId: null,
      entityId: saved.id,
      before: null,
      after: { platform: 'facebook', pageId: v.pageId, pageName: v.pageName, store: store.id, secretsSet: ['page_token', 'app_secret', 'verify_token'], ...(copyFrom ? { copiedFrom: `copied from ${copyFrom.pageName}` } : {}) },
      source: 'web',
    });
    return { channelId: saved.id };
  });
}

/** Change the page name and/or replace secrets. A blank secret box leaves that secret as it is. A NEW page token is checked against Facebook (it must be this page's own). */
export async function editSocialChannel(
  run: TxRunner,
  actor: Actor,
  input: { channelId: string; pageName: string; pageToken?: string; appSecret?: string; verifyToken?: string },
  deps: HubDeps = {},
): Promise<{ replaced: SecretField[] }> {
  // 1. authorize and validate, then close the transaction before the network is touched
  const { v, pageId } = await run(async (tx) => {
    await authorize(tx, actor, 'manage_social_channels', {});
    const v = assertFieldRules(SOCIAL_CHANNEL_EDIT_RULES, { pageName: input.pageName, pageToken: input.pageToken ?? '', appSecret: input.appSecret ?? '', verifyToken: input.verifyToken ?? '' });
    const before = await socialRepo.getChannel(tx, actor.orgId, input.channelId);
    if (!before) throw gone(`social: channel ${input.channelId.slice(0, 40)} not in org`, 'Facebook page');
    return { v, pageId: before.externalPageId };
  });
  // 2. a new page token must belong to this page (the same check as connecting), asked with no transaction open
  if (v.pageToken) await assertTokenOwnsPage(deps, v.pageToken, pageId);
  // 3. write
  return run(async (tx) => {
    await authorize(tx, actor, 'manage_social_channels', {});
    const before = await socialRepo.getChannel(tx, actor.orgId, input.channelId);
    if (!before) throw gone(`social: channel ${input.channelId.slice(0, 40)} not in org`, 'Facebook page');
    const patch: { pageName: string; pageTokenEnc?: string; appSecretEnc?: string; verifyTokenEnc?: string } = { pageName: v.pageName ?? before.pageName };
    const replaced: SecretField[] = [];
    const typed = Object.values({ a: v.pageToken, b: v.appSecret, c: v.verifyToken }).some((x) => x !== null && x !== undefined);
    const master = typed ? requireMasterKey(deps) : null;
    if (master && v.pageToken) {
      patch.pageTokenEnc = encryptSecret(v.pageToken, master, secretContext(actor.orgId, before.id, 'page_token'));
      replaced.push('page_token');
    }
    if (master && v.appSecret) {
      patch.appSecretEnc = encryptSecret(v.appSecret, master, secretContext(actor.orgId, before.id, 'app_secret'));
      replaced.push('app_secret');
    }
    if (master && v.verifyToken) {
      patch.verifyTokenEnc = encryptSecret(v.verifyToken, master, secretContext(actor.orgId, before.id, 'verify_token'));
      replaced.push('verify_token');
    }
    try {
      await socialRepo.updateChannel(tx, actor.orgId, before.id, patch, actor.personId);
    } catch {
      throw refuse('social: updating the channel failed', 'The page could not be saved just now. Try again; if it keeps failing, tell whoever looks after the system.');
    }
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'social_channel.updated',
      storeId: null,
      entityId: before.id,
      before: { pageName: before.pageName },
      after: { pageName: patch.pageName, secretsReplaced: replaced },
      source: 'web',
    });
    return { replaced };
  });
}

export async function setSocialChannelStatus(tx: Tx, actor: Actor, input: { channelId: string; status: string }): Promise<void> {
  await authorize(tx, actor, 'manage_social_channels', {});
  if (input.status !== 'active' && input.status !== 'paused') throw refuse('social: status must be active or paused', 'Choose Active or Paused.');
  const before = await socialRepo.getChannel(tx, actor.orgId, input.channelId);
  if (!before) throw gone(`social: channel ${input.channelId.slice(0, 40)} not in org`, 'Facebook page');
  if (before.status === input.status) return;
  await socialRepo.updateChannel(tx, actor.orgId, before.id, { status: input.status }, actor.personId);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'social_channel.status_set',
    storeId: null,
    entityId: before.id,
    before: { status: before.status },
    after: { status: input.status },
    source: 'web',
  });
}

/**
 * The ONLY place a channel's ciphertexts are opened. Returns plaintext secrets to the webhook door and the sender, inside this package; never exported from the package index.
 * Null when the channel does not exist in this organisation or a ciphertext cannot be opened (a wrong server key, or a changed row): the caller treats both as "cannot use".
 */
export async function openChannelSecrets(
  tx: Tx,
  orgId: string,
  channelId: string,
  deps: HubDeps = {},
): Promise<{ pageToken: string; appSecret: string; verifyToken: string } | null> {
  const enc = await socialRepo.getChannelSecrets(tx, orgId, channelId);
  if (!enc) return null;
  const master = requireMasterKey(deps);
  try {
    return {
      pageToken: decryptSecret(enc.pageTokenEnc, master, secretContext(orgId, channelId, 'page_token')),
      appSecret: decryptSecret(enc.appSecretEnc, master, secretContext(orgId, channelId, 'app_secret')),
      verifyToken: decryptSecret(enc.verifyTokenEnc, master, secretContext(orgId, channelId, 'verify_token')),
    };
  } catch {
    return null;
  }
}

/**
 * The webhook's secrets for a set of channels, read in ONE transaction and opened in memory (the webhook used to open one transaction per connected page). A channel whose
 * ciphertext cannot be opened is absent from `secrets` and listed in `unreadable` (T-663 R8, DEF-973): it used to vanish silently, so Meta's deliveries to that page were refused
 * as a bad signature with nothing in any log or on the settings screen. The warn line carries the channel id only, never an org, a ciphertext or a secret.
 */
export async function openWebhookSecrets(
  rows: readonly { orgId: string; channelId: string }[],
  deps: HubDeps & { readonly readSecrets?: typeof socialRepo.webhookSecrets } = {},
  /** T-760 S-20: a POST needs only the app secret and the GET handshake only the verify token; the one not needed is not opened (it is `null`). */
  which: 'app' | 'verify' | 'both' = 'both',
): Promise<{ secrets: Map<string, { appSecret: string | null; verifyToken: string | null }>; unreadable: string[] }> {
  const secrets = new Map<string, { appSecret: string | null; verifyToken: string | null }>();
  const unreadable: string[] = [];
  if (rows.length === 0) return { secrets, unreadable };
  const master = requireMasterKey(deps);
  for (const r of await (deps.readSecrets ?? socialRepo.webhookSecrets)(rows)) {
    try {
      secrets.set(r.channelId, {
        appSecret: which === 'verify' ? null : decryptSecret(r.appSecretEnc, master, secretContext(r.orgId, r.channelId, 'app_secret')),
        verifyToken: which === 'app' ? null : decryptSecret(r.verifyTokenEnc, master, secretContext(r.orgId, r.channelId, 'verify_token')),
      });
    } catch {
      unreadable.push(r.channelId);
      logger.warn({ channelId: r.channelId }, 'social: channel secret unreadable');
    }
  }
  return { secrets, unreadable };
}

/** Whether the server can encrypt and open channel secrets (the same master key as the AI hub). The screen warns when it is not. */
export function socialSecretsReady(deps: HubDeps = {}): boolean {
  return masterKeyOf(deps).state === 'ok';
}

import { createHmac } from 'node:crypto';
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

/**
 * T-654 S1 - the Messenger inbox against real Postgres and a FAKE provider and a FAKE Graph API (no network, ever).
 *
 * MUTANTS (each goes red): the signature check skipped (the bad-signature test: a forged body is stored); the duplicate check and the unique index's ON CONFLICT removed (the retried
 * delivery stores two rows); an entry for a page whose secret did not verify THIS body processed (the foreign-signature test); `authorize(... 'reply_social_messages', { storeId })` removed
 * from getConversationView / sendReply (the other-store tests); the 24-hour check removed from sendReply (the window test); a Graph failure stored as sent; `listChannels` selecting a
 * `*_enc` column (the no-secrets scan); the drafter's tool store taken from the model's arguments (the injected-store test); `automated` dropped from the drafter's call (the daily-limit
 * test); the AI switch not honoured (the switched-off test); the purge cutoff not applied (the retention test).
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { AuthorizationError } from '@shareat/auth';
import { closeDb, RefusalError, socialRepo } from '@shareat/db';
import type { HttpClient } from '@shareat/ai';
import {
  connectSocialChannel,
  discardDraft,
  draftReplyForConversation,
  editSocialChannel,
  getConversationView,
  listInbox,
  listSocialChannels,
  purgeOldMessages,
  recentWebhookDeliveries,
  receiveWebhook,
  resolvePendingSend,
  saveAiSettings,
  sendReply,
  setBusinessRule,
  setConversationDone,
  setSocialChannelStatus,
  verifyWebhookHandshake,
} from '@shareat/domain';
import { toBusinessDate } from '@shareat/core/datetime';
import { logger } from '@shareat/core/logger';
import { MASTER, asOrg, makeWorld, readyHub, runnerFor, scripted, toolTexts, type Turn, type World } from './t641-ask-world';
import { uniqueStamp, uniqueStampDigits } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 6 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

// Graph is faked everywhere: GET /me?fields=id answers with the page id a token was minted for (registered by connect()); nothing touches the network.
const pageOfToken = new Map<string, string>();
const meGraph: HttpClient = async (req) => {
  if (req.method === 'GET' && req.url.includes('/me?fields=id')) {
    const token = (req.headers.authorization ?? '').replace('Bearer ', '');
    const id = pageOfToken.get(token);
    return id ? { status: 200, body: JSON.stringify({ id }) } : { status: 400, body: JSON.stringify({ error: { code: 190 } }) };
  }
  return { status: 500, body: '{}' };
};
const deps = { masterKey: MASTER, http: meGraph };
let seq = 0;
const secrets = () => {
  const n = `${uniqueStamp()}-${++seq}`;
  return { pageToken: `EAAG-page-token-${n}-ABCDEFGHIJKLMNOP`, appSecret: `appsecret${n}abcdef0123456789`, verifyToken: `verify-token-${n}-abc` };
};
const uniquePageId = () => `${uniqueStampDigits()}`;

interface Chan {
  id: string;
  pageId: string;
  storeId: string;
  secrets: ReturnType<typeof secrets>;
}
async function connect(w: World, storeId: string, who: World['admin'] = w.admin): Promise<Chan> {
  const s = secrets();
  const pageId = uniquePageId();
  pageOfToken.set(s.pageToken, pageId);
  const r = await connectSocialChannel(runnerFor(w.orgId), who, { storeId, pageId, pageName: `Page ${pageId.slice(-4)}`, pageToken: s.pageToken, appSecret: s.appSecret, verifyToken: s.verifyToken }, deps);
  return { id: r.channelId, pageId, storeId, secrets: s };
}
async function world(tag: string): Promise<World> {
  const w = await makeWorld(sql, `t654-${tag}`);
  await readyHub(w);
  return w;
}

let midSeq = 0;
function body(pageId: string, events: { psid?: string; text?: string; mid?: string; echo?: boolean; attachments?: unknown[]; ts?: number }[]): Buffer {
  return Buffer.from(
    JSON.stringify({
      object: 'page',
      entry: [
        {
          id: pageId,
          time: Date.now(),
          messaging: events.map((e) => ({
            sender: { id: e.psid ?? '5550001' },
            recipient: { id: pageId },
            timestamp: e.ts ?? Date.now(),
            message: { mid: e.mid ?? `m_${uniqueStamp()}_${++midSeq}`, ...(e.text !== undefined ? { text: e.text } : {}), ...(e.echo ? { is_echo: true } : {}), ...(e.attachments ? { attachments: e.attachments } : {}) },
          })),
        },
      ],
    }),
  );
}
const sign = (raw: Buffer, secret: string): string => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const countMessages = async (orgId: string): Promise<number> => Number((await sql<{ n: string }[]>`select count(*)::text as n from social_messages where org_id = ${orgId}`)[0]!.n);
const messageRows = (orgId: string) => sql<{ direction: string; kind: string; body: string; external_message_id: string | null }[]>`select direction, kind, body, external_message_id from social_messages where org_id = ${orgId} and send_status is distinct from 'failed' order by created_at, id`;
const failedRows = (orgId: string) => sql<{ body: string }[]>`select body from social_messages where org_id = ${orgId} and send_status = 'failed'`;

describe('T-654 S1 the webhook: signature, handshake, idempotence', () => {
  it('a bad or missing signature is refused 401 and NOTHING is stored [kills: a webhook that stores before it verifies]', async () => {
    const w = await world('sig');
    const c = await connect(w, w.storeA);
    const raw = body(c.pageId, [{ text: 'may pork po?' }]);
    expect((await receiveWebhook(raw, sign(raw, 'not-the-secret-at-all'), deps)).status).toBe(401);
    expect((await receiveWebhook(raw, null, deps)).status).toBe(401);
    expect((await receiveWebhook(raw, 'sha256=zzzz', deps)).status).toBe(401);
    expect((await receiveWebhook(raw, sign(raw, c.secrets.appSecret).replace('sha256=', 'md5='), deps)).status).toBe(401);
    // a body altered after signing
    const sig = sign(raw, c.secrets.appSecret);
    expect((await receiveWebhook(Buffer.concat([raw, Buffer.from(' ')]), sig, deps)).status).toBe(401);
    expect(await countMessages(w.orgId)).toBe(0);
  });

  it('a good signature stores the message, opens the conversation with a 24-hour window and asks for a draft [kills: a window that is not last inbound + 24h]', async () => {
    const w = await world('good');
    const c = await connect(w, w.storeA);
    const at = Date.now() - 60_000;
    const raw = body(c.pageId, [{ text: 'may pork po?', ts: at }]);
    const out = await receiveWebhook(raw, sign(raw, c.secrets.appSecret), deps);
    expect(out.status).toBe(200);
    if (out.status !== 200) return;
    expect(out.stored).toBe(1);
    expect(out.drafts).toHaveLength(1);
    const [conv] = await sql<{ last_inbound_at: Date; window_ends_at: Date; status: string }[]>`select last_inbound_at, window_ends_at, status from social_conversations where org_id = ${w.orgId}`;
    expect(conv!.window_ends_at.getTime() - conv!.last_inbound_at.getTime()).toBe(24 * 60 * 60 * 1000);
    expect(conv!.last_inbound_at.getTime()).toBe(at);
    expect((await messageRows(w.orgId)).map((m) => [m.direction, m.kind, m.body])).toEqual([['in', 'message', 'may pork po?']]);
  });

  it('the verify handshake: the right token echoes the challenge; a wrong token, a paused page, a wrong mode or a markup challenge is refused [kills: a handshake that answers anyone]', async () => {
    const w = await world('hs');
    const c = await connect(w, w.storeA);
    const ok = await verifyWebhookHandshake({ mode: 'subscribe', token: c.secrets.verifyToken, challenge: '1158201444' }, deps);
    expect(ok).toEqual({ ok: true, challenge: '1158201444' });
    expect((await verifyWebhookHandshake({ mode: 'subscribe', token: 'wrong-token-value', challenge: '1158201444' }, deps)).ok).toBe(false);
    expect((await verifyWebhookHandshake({ mode: 'unsubscribe', token: c.secrets.verifyToken, challenge: '1158201444' }, deps)).ok).toBe(false);
    expect((await verifyWebhookHandshake({ mode: 'subscribe', token: c.secrets.verifyToken, challenge: '<script>alert(1)</script>' }, deps)).ok).toBe(false);
    expect((await verifyWebhookHandshake({ mode: 'subscribe', token: null, challenge: '1' }, deps)).ok).toBe(false);
    await asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.admin, { channelId: c.id, status: 'paused' }));
    expect((await verifyWebhookHandshake({ mode: 'subscribe', token: c.secrets.verifyToken, challenge: '1158201444' }, deps)).ok).toBe(false);
  });

  it('the same delivery twice stores ONE row, and a replay does not reopen a conversation staff marked done [kills: a webhook retry that duplicates or reopens]', async () => {
    const w = await world('dup');
    const c = await connect(w, w.storeA);
    const raw = body(c.pageId, [{ text: 'hello', mid: 'm_dup_1' }]);
    const sig = sign(raw, c.secrets.appSecret);
    const first = await receiveWebhook(raw, sig, deps);
    expect(first.status === 200 && first.stored).toBe(1);
    const [conv] = await sql<{ id: string }[]>`select id from social_conversations where org_id = ${w.orgId}`;
    await asOrg(w.orgId, (tx) => setConversationDone(tx, w.admin, { conversationId: conv!.id, done: true }));
    const second = await receiveWebhook(raw, sig, deps);
    expect(second.status === 200 && second.stored).toBe(0);
    expect(second.status === 200 && second.drafts.length).toBe(0);
    expect(await countMessages(w.orgId)).toBe(1);
    const [after] = await sql<{ status: string }[]>`select status from social_conversations where id = ${conv!.id}`;
    expect(after!.status).toBe('done');
    // a NEW customer message reopens it
    const raw2 = body(c.pageId, [{ text: 'hello again', mid: 'm_dup_2' }]);
    await receiveWebhook(raw2, sign(raw2, c.secrets.appSecret), deps);
    expect((await sql<{ status: string }[]>`select status from social_conversations where id = ${conv!.id}`)[0]!.status).toBe('open');
  });

  it('an entry for a page that is not connected is ignored with a 200; so is one whose secret did not verify THIS body [kills: a webhook that trusts any page id in a signed body]', async () => {
    const w = await world('unk');
    const a = await connect(w, w.storeA);
    const b = await connect(w, w.storeB);
    // signed with A's secret, but naming an unknown page
    const unknown = body('999000111222', [{ text: 'lost' }]);
    const r1 = await receiveWebhook(unknown, sign(unknown, a.secrets.appSecret), deps);
    expect(r1.status === 200 && [r1.stored, r1.ignored]).toEqual([0, 1]);
    // signed with A's secret but naming B's page: B's secret did not sign it
    const cross = body(b.pageId, [{ text: 'forged for B' }]);
    const r2 = await receiveWebhook(cross, sign(cross, a.secrets.appSecret), deps);
    expect(r2.status === 200 && [r2.stored, r2.ignored]).toEqual([0, 1]);
    expect(await countMessages(w.orgId)).toBe(0);
  });

  it('echoes are dropped, a photo becomes a placeholder, a paused page is ignored [kills: our own sends stored as customer messages; a file stored]', async () => {
    const w = await world('misc');
    const c = await connect(w, w.storeA);
    const raw = body(c.pageId, [{ text: 'we sent this', echo: true }, { attachments: [{ type: 'image', payload: { url: 'https://example.invalid/x.jpg' } }] }, { text: 'real one' }]);
    const out = await receiveWebhook(raw, sign(raw, c.secrets.appSecret), deps);
    expect(out.status === 200 && out.stored).toBe(2);
    expect((await messageRows(w.orgId)).map((m) => m.body).sort()).toEqual(['[photo]', 'real one']);
    await asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.admin, { channelId: c.id, status: 'paused' }));
    const raw2 = body(c.pageId, [{ text: 'while paused' }]);
    const paused = await receiveWebhook(raw2, sign(raw2, c.secrets.appSecret), deps);
    expect(paused.status === 200 && [paused.stored, paused.ignored]).toEqual([0, 1]);
    expect(await countMessages(w.orgId)).toBe(2);
  });
});

async function inbound(w: World, c: Chan, text: string, psid = '7770001', ts = Date.now()): Promise<string> {
  const raw = body(c.pageId, [{ text, psid, ts }]);
  const out = await receiveWebhook(raw, sign(raw, c.secrets.appSecret), deps);
  if (out.status !== 200 || out.drafts.length === 0) throw new Error('inbound was not stored');
  return out.drafts[0]!.conversationId;
}
const fakeGraph = (reply: { status: number; body: unknown }) => {
  const calls: { url: string; headers: Readonly<Record<string, string>>; body: string }[] = [];
  const http: HttpClient = async (req) => {
    calls.push({ url: req.url, headers: req.headers, body: req.body });
    return { status: reply.status, body: JSON.stringify(reply.body) };
  };
  return { http, calls };
};

describe('T-654 S1 the inbox: stores, the 24-hour window, sending', () => {
  it('a store-scoped replier sees and answers only their own store: another store\'s conversation is refused for read, send, done and discard [kills: a store taken from the request or no store check]', async () => {
    const w = await world('stores');
    const a = await connect(w, w.storeA);
    const b = await connect(w, w.storeB);
    const convA = await inbound(w, a, 'hi A');
    const convB = await inbound(w, b, 'hi B');
    const run = runnerFor(w.orgId);
    // the manager of store A only
    const mine = await asOrg(w.orgId, (tx) => listInbox(tx, w.manager)).then((p) => p.rows);
    expect(mine.map((r) => r.id)).toEqual([convA]);
    await expect(asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, convB))).rejects.toBeInstanceOf(AuthorizationError);
    const sneaky = fakeGraph({ status: 200, body: { message_id: 'x' } });
    await expect(sendReply(run, w.manager, { conversationId: convB, body: 'sneaky' }, { ...deps, http: sneaky.http })).rejects.toBeInstanceOf(AuthorizationError);
    // refused BEFORE the network: nothing reached Meta under another store's page token
    expect(sneaky.calls).toHaveLength(0);
    await expect(asOrg(w.orgId, (tx) => setConversationDone(tx, w.manager, { conversationId: convB, done: true }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => discardDraft(tx, w.manager, { conversationId: convB }))).rejects.toBeInstanceOf(AuthorizationError);
    // a manager of both stores sees both; staff with no grant sees none and is refused
    expect((await asOrg(w.orgId, (tx) => listInbox(tx, w.managerBoth))).rows.map((r) => r.id).sort()).toEqual([convA, convB].sort());
    expect((await asOrg(w.orgId, (tx) => listInbox(tx, w.staff))).rows).toEqual([]);
    await expect(asOrg(w.orgId, (tx) => getConversationView(tx, w.staff, convA))).rejects.toBeInstanceOf(AuthorizationError);
    // another ORGANISATION's person
    await expect(asOrg(w.other.orgId, (tx) => getConversationView(tx, w.other.manager, convA))).rejects.toBeInstanceOf(RefusalError);
  });

  it('Send after the 24-hour window is refused in the DOMAIN and the Graph API is never called; inside the window it sends as the page and stores the sender [kills: a window enforced only by the screen]', async () => {
    const w = await world('window');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'may pork po?');
    const run = runnerFor(w.orgId);
    const graph = fakeGraph({ status: 200, body: { recipient_id: '7770001', message_id: 'm_out_1' } });
    const late = () => new Date(Date.now() + 24 * 60 * 60 * 1000 + 1000);
    const err = await sendReply(run, w.manager, { conversationId: conv, body: 'Yes po!' }, { ...deps, http: graph.http, now: late }).then(() => null, (e: unknown) => e);
    expect(err instanceof RefusalError).toBe(true);
    expect((err as RefusalError).userMessage).toMatch(/24-hour/);
    expect(graph.calls).toHaveLength(0);
    // the view says why Send is off
    const v = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv, late()));
    expect(v.windowOpen).toBe(false);
    expect(v.sendBlockedReason).toMatch(/24-hour/);
    // inside the window
    const sent = await sendReply(run, w.manager, { conversationId: conv, body: '  Yes po, we have pork!  ' }, { ...deps, http: graph.http });
    expect(sent.messageId).toBeTruthy();
    expect(graph.calls).toHaveLength(1);
    const call = graph.calls[0]!;
    expect(call.url).toBe('https://graph.facebook.com/v21.0/me/messages');
    expect(call.url).not.toContain(c.secrets.pageToken);
    expect(call.headers.authorization).toBe(`Bearer ${c.secrets.pageToken}`);
    expect(JSON.parse(call.body)).toEqual({ recipient: { id: '7770001' }, messaging_type: 'RESPONSE', message: { text: 'Yes po, we have pork!' } });
    const [row] = await sql<{ sent_by_person_id: string; external_message_id: string; body: string; direction: string; kind: string }[]>`select sent_by_person_id, external_message_id, body, direction, kind from social_messages where id = ${sent.messageId}`;
    expect(row).toMatchObject({ sent_by_person_id: w.manager.personId, external_message_id: 'm_out_1', body: 'Yes po, we have pork!', direction: 'out', kind: 'message' });
    // the audit row carries the length, never the text
    const [aud] = await sql<{ after: unknown }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'social_message.sent'`;
    expect(JSON.stringify(aud!.after)).not.toContain('pork');
  });

  it('a Graph error shows one plain sentence and stores NOTHING as sent; a rejected token and an empty reply likewise [kills: a failed send recorded as sent]', async () => {
    const w = await world('graph');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hello');
    const run = runnerFor(w.orgId);
    const sentence = async (reply: { status: number; body: unknown }, text = 'ok po') => {
      const e = await sendReply(run, w.manager, { conversationId: conv, body: text }, { ...deps, http: fakeGraph(reply).http }).then(() => null, (x: unknown) => x);
      expect(e instanceof RefusalError, `expected a refusal, got ${String((e as Error | null)?.message)}`).toBe(true);
      return (e as RefusalError).userMessage as string;
    };
    const s1 = await sentence({ status: 400, body: { error: { message: `Invalid OAuth access token ${c.secrets.pageToken}`, code: 1 } } });
    expect(s1).toMatch(/did not accept/);
    expect(s1).not.toContain(c.secrets.pageToken);
    expect(await sentence({ status: 400, body: { error: { message: 'x', code: 190 } } })).toMatch(/refused the page token/);
    expect(await sentence({ status: 400, body: { error: { message: 'x', code: 10, error_subcode: 2018278 } } })).toMatch(/24-hour/);
    expect(await sentence({ status: 200, body: { message_id: 'm' } }, '   ')).toMatch(/1 to 2000/);
    const outs = (await messageRows(w.orgId)).filter((m) => m.direction === 'out');
    expect(outs).toEqual([]); // nothing was stored as sent: a refused send leaves only a row marked failed, which no screen lists
    expect((await failedRows(w.orgId)).length).toBe(3);
  });

  it('a paused page cannot send; secrets are never in any reader output [kills: a send through a paused page; a list that selects the ciphertext]', async () => {
    const w = await world('secrets');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hello');
    const listed = await asOrg(w.orgId, (tx) => listSocialChannels(tx, w.admin));
    const view = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    const inbox = await asOrg(w.orgId, (tx) => listInbox(tx, w.manager)).then((p) => p.rows);
    const channel = await asOrg(w.orgId, (tx) => socialRepo.getChannel(tx, w.orgId, c.id));
    const dump = JSON.stringify({ listed, view, inbox, channel });
    for (const secret of Object.values(c.secrets)) expect(dump).not.toContain(secret);
    expect(dump).not.toMatch(/v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\./);
    expect(dump).not.toMatch(/_enc"/);
    // the stored envelope is bound to its org + channel + field: it does not open under another field's context (decrypt fails -> null from the only opener)
    const [raw] = await sql<{ page_token_enc: string }[]>`select page_token_enc from social_channels where id = ${c.id}`;
    expect(raw!.page_token_enc.startsWith('v1.')).toBe(true);
    expect(raw!.page_token_enc).not.toContain(c.secrets.pageToken);
    await asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.admin, { channelId: c.id, status: 'paused' }));
    const e = await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'hi' }, { ...deps, http: fakeGraph({ status: 200, body: {} }).http }).then(() => null, (x: unknown) => x);
    expect(e instanceof RefusalError && e.userMessage).toMatch(/paused/);
  });

  it('settings are admin only: a manager and staff are refused connect, edit, pause and purge; an edit with a blank secret keeps it, a typed one replaces it and the audit names which [kills: a manager who can hand the system a token]', async () => {
    const w = await world('admin');
    const c = await connect(w, w.storeA);
    const s = secrets();
    const attempt = (who: World['admin']) =>
      connectSocialChannel(runnerFor(w.orgId), who, { storeId: w.storeA, pageId: uniquePageId(), pageName: 'X', pageToken: s.pageToken, appSecret: s.appSecret, verifyToken: s.verifyToken }, deps);
    await expect(attempt(w.manager)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(attempt(w.staff)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(editSocialChannel(runnerFor(w.orgId), w.manager, { channelId: c.id, pageName: 'Hacked' }, deps)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.manager, { channelId: c.id, status: 'paused' }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => purgeOldMessages(tx, w.manager))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => listSocialChannels(tx, w.manager))).rejects.toBeInstanceOf(AuthorizationError);
    // a blank secret box keeps the secret (the webhook still verifies with the OLD app secret); a typed one replaces it
    const keep = await editSocialChannel(runnerFor(w.orgId), w.admin, { channelId: c.id, pageName: 'Renamed' }, deps);
    expect(keep.replaced).toEqual([]);
    const raw = body(c.pageId, [{ text: 'still verifies' }]);
    expect((await receiveWebhook(raw, sign(raw, c.secrets.appSecret), deps)).status).toBe(200);
    const fresh = secrets();
    const swap = await editSocialChannel(runnerFor(w.orgId), w.admin, { channelId: c.id, pageName: 'Renamed', appSecret: fresh.appSecret }, deps);
    expect(swap.replaced).toEqual(['app_secret']);
    const raw2 = body(c.pageId, [{ text: 'old secret' }]);
    expect((await receiveWebhook(raw2, sign(raw2, c.secrets.appSecret), deps)).status).toBe(401);
    expect((await receiveWebhook(raw2, sign(raw2, fresh.appSecret), deps)).status).toBe(200);
    const audits = await sql<{ action: string; before: unknown; after: unknown }[]>`select action, before, after from audit_log where org_id = ${w.orgId} and action like 'social_channel.%' order by occurred_at, id`;
    expect(audits.map((a) => a.action)).toEqual(['social_channel.connected', 'social_channel.updated', 'social_channel.updated']);
    const everything = JSON.stringify(audits);
    for (const secret of [...Object.values(c.secrets), ...Object.values(fresh)]) expect(everything).not.toContain(secret);
    expect(audits[2]!.after).toMatchObject({ secretsReplaced: ['app_secret'] });
  });
});

const turns = (t: Turn[]) => scripted(t);

describe('T-654 S1 the drafter', () => {
  it('stores ONE ai_draft for a person to send, as the org\'s non-human drafter person, and the draft stops being open once a reply is sent [kills: a draft sent automatically; a draft that stays open]', async () => {
    const w = await world('draft');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'May pork po?');
    const s = turns([{ calls: [{ tool: 'storeMenu' }] }, { text: 'Hi po! Let me check the menu for you.' }]);
    const out = await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http: s.http });
    expect(out.drafted).toBe(true);
    expect((await messageRows(w.orgId)).filter((m) => m.kind === 'ai_draft').map((m) => m.body)).toEqual(['Hi po! Let me check the menu for you.']);
    // nothing was sent: no 'out' message of kind message
    expect((await messageRows(w.orgId)).filter((m) => m.direction === 'out' && m.kind === 'message')).toEqual([]);
    // the system prompt tells the model the customer text is data; the customer's words are inside a JSON value, not prose
    const first = s.seen[0]!.raw;
    expect(first).toMatch(/DATA/);
    expect(first).toContain('{\\"conversation\\":[{\\"from\\":\\"customer\\",\\"text\\":\\"May pork po?\\"}]}');
    const view = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    expect(view.draft?.body).toBe('Hi po! Let me check the menu for you.');
    await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'Hi po!' }, { ...deps, http: fakeGraph({ status: 200, body: { message_id: 'm1' } }).http });
    expect((await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv))).draft).toBeNull();
    // the drafter person is non-human (no role) and the calls are logged under it with the feature key
    const calls = await sql<{ feature: string; person_id: string }[]>`select feature, person_id from ai_calls where org_id = ${w.orgId} and feature like 'social.%' and error_code is distinct from 'reserved'`;
    expect(calls.map((x) => x.feature).sort()).toEqual(['social.reply_draft', 'social.reply_draft.step']);
    const [p] = await sql<{ kind: string; is_active: boolean; display_name: string }[]>`select kind, is_active, display_name from persons where id = ${calls[0]!.person_id}`;
    expect(p).toMatchObject({ kind: 'terminal', is_active: false });
    expect(await sql`select 1 from person_roles where person_id = ${calls[0]!.person_id}`).toHaveLength(0);
  });

  it('the tools run for the CHANNEL\'s store even when the model asks for another store or organisation [kills: a tool store taken from the model]', async () => {
    const w = await world('inject');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'where are you?');
    const s = turns([{ calls: [{ tool: 'storeInfo', args: { storeId: w.storeB, orgId: w.other.orgId, store: 'Other Org Store X' } }] }, { text: 'Please see the address.' }]);
    await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http: s.http });
    const result = toolTexts(s, 1).join('\n');
    expect(result).toContain('Store: Test Store A');
    expect(result).not.toContain('Test Store B');
    expect(result).not.toContain('Other Org Store X');
    // an unknown tool name is a sentence, not a lookup
    const s2 = turns([{ calls: [{ tool: 'onHandStock', args: { storeId: w.storeA } }] }, { text: 'I will ask the team po.' }]);
    await inbound(w, c, 'how much pork is left?', '7770002');
    const conv2 = (await sql<{ id: string }[]>`select id from social_conversations where org_id = ${w.orgId} and external_user_id = '7770002'`)[0]!.id;
    await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv2, { masterKey: MASTER, http: s2.http });
    expect(toolTexts(s2, 1).join('\n')).toMatch(/does not exist/);
    // the tool never reveals stock: the menu has no on-hand figure and the info has no cost
    expect(toolTexts(s, 1).join('\n')).not.toMatch(/on hand|cost/i);
  });

  it('with AI switched off for the organisation or for the store no draft is made and no model is called, and the inbox still works [kills: a drafter that ignores the switches]', async () => {
    const w = await world('off');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hello');
    const s = turns([{ text: 'should not be asked' }]);
    await asOrg(w.orgId, (tx) => saveAiSettings(tx, w.sup, { enabled: '0', monthlyCapPesos: '1000', dailyLimitPerPerson: '30', pesosPerUsd: '58', warnAtPercent: '80' }));
    const off = await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http: s.http });
    expect(off).toEqual({ drafted: false, reason: 'unavailable' });
    expect(s.count()).toBe(0);
    const view = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    expect(view.draft).toBeNull();
    expect(view.messages.map((m) => m.body)).toEqual(['hello']);
    expect((await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'We are open po' }, { ...deps, http: fakeGraph({ status: 200, body: { message_id: 'm2' } }).http })).messageId).toBeTruthy();
    // back on at the org, off for the store
    await asOrg(w.orgId, (tx) => saveAiSettings(tx, w.sup, { enabled: '1', monthlyCapPesos: '1000', dailyLimitPerPerson: '30', pesosPerUsd: '58', warnAtPercent: '80' }));
    await sql`insert into ai_store_switches (org_id, store_id, enabled) values (${w.orgId}, ${w.storeA}, false)`;
    const conv2 = await inbound(w, c, 'again', '7770009');
    const off2 = await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv2, { masterKey: MASTER, http: s.http });
    expect(off2.drafted).toBe(false);
    expect(s.count()).toBe(0);
  });

  it('the per-person daily limit does not throttle the drafter (a machine is not one person asking), but the monthly cap still does [kills: a drafter stopped at 30 customers a day; a drafter that ignores the cap]', async () => {
    const w = await world('limit');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hello');
    await asOrg(w.orgId, (tx) => saveAiSettings(tx, w.sup, { enabled: '1', monthlyCapPesos: '1000', dailyLimitPerPerson: '0', pesosPerUsd: '58', warnAtPercent: '80' }));
    const ok = await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http: turns([{ text: 'Hello po!' }]).http });
    expect(ok.drafted).toBe(true);
    await asOrg(w.orgId, (tx) => saveAiSettings(tx, w.sup, { enabled: '1', monthlyCapPesos: '0', dailyLimitPerPerson: '30', pesosPerUsd: '58', warnAtPercent: '80' }));
    const conv2 = await inbound(w, c, 'again', '7770003');
    const capped = await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv2, { masterKey: MASTER, http: turns([{ text: 'x' }]).http });
    expect(capped.drafted).toBe(false);
  });

  it('a newer customer message that arrives while the model is thinking supersedes the older draft; a paused page makes no draft [kills: a stale draft for an old question]', async () => {
    const w = await world('super');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'first question');
    const racing: HttpClient = async (req) => {
      // while the model "thinks", the customer writes again
      const raw = body(c.pageId, [{ text: 'second question', psid: '7770001' }]);
      await receiveWebhook(raw, sign(raw, c.secrets.appSecret), deps);
      return turns([{ text: 'answer to the first' }]).http(req);
    };
    const out = await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http: racing });
    expect(out).toEqual({ drafted: false, reason: 'superseded' });
    expect((await messageRows(w.orgId)).filter((m) => m.kind === 'ai_draft')).toEqual([]);
    await asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.admin, { channelId: c.id, status: 'paused' }));
    const paused = await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http: turns([{ text: 'x' }]).http });
    expect(paused).toEqual({ drafted: false, reason: 'paused' });
  });

  it('Discard deletes only the open draft and is audited without its text; the drafter person is created once [kills: a discard that deletes a sent message]', async () => {
    const w = await world('discard');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hello');
    await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http: turns([{ text: 'Draft text SECRETWORD' }]).http });
    const r = await asOrg(w.orgId, (tx) => discardDraft(tx, w.manager, { conversationId: conv }));
    expect(r.discarded).toBe(true);
    expect((await messageRows(w.orgId)).filter((m) => m.kind === 'ai_draft')).toEqual([]);
    expect((await asOrg(w.orgId, (tx) => discardDraft(tx, w.manager, { conversationId: conv }))).discarded).toBe(false);
    const aud = await sql<{ action: string; before: unknown; after: unknown }[]>`select action, before, after from audit_log where org_id = ${w.orgId} and action = 'social_message.discarded'`;
    expect(aud).toHaveLength(1);
    expect(JSON.stringify(aud)).not.toContain('SECRETWORD');
    await draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http: turns([{ text: 'Second draft' }]).http });
    const persons = await sql`select id from persons where org_id = ${w.orgId} and display_name = 'Messenger drafter (system)'`;
    expect(persons).toHaveLength(1);
  });
});

describe('T-654 S1 retention', () => {
  it('the purge deletes messages older than social.message_retention_days (default 180) and the conversations left empty, keeps newer ones, audits counts only, and is admin only [kills: a purge that ignores the rule or deletes a live conversation]', async () => {
    const w = await world('purge');
    const c = await connect(w, w.storeA);
    const old = await inbound(w, c, 'ancient customer text', '7771111');
    const fresh = await inbound(w, c, 'recent customer text', '7772222');
    await sql`update social_messages set created_at = now() - interval '200 days' where org_id = ${w.orgId} and conversation_id = ${old}`;
    await sql`update social_conversations set last_inbound_at = now() - interval '200 days', window_ends_at = now() - interval '199 days' where id = ${old}`;
    await expect(asOrg(w.orgId, (tx) => purgeOldMessages(tx, w.manager))).rejects.toBeInstanceOf(AuthorizationError);
    const r = await asOrg(w.orgId, (tx) => purgeOldMessages(tx, w.admin));
    expect(r).toEqual({ messages: 1, conversations: 1, days: 180 });
    expect((await messageRows(w.orgId)).map((m) => m.body)).toEqual(['recent customer text']);
    expect((await sql`select id from social_conversations where id = ${old}`).length).toBe(0);
    expect((await sql`select id from social_conversations where id = ${fresh}`).length).toBe(1);
    const [aud] = await sql<{ after: unknown }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'social_message.purged'`;
    expect(aud!.after).toEqual({ days: 180, messages: 1, conversations: 1 });
    expect(JSON.stringify(aud)).not.toContain('customer text');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// PR #399 security audit fixes. MUTANTS (each goes red): the header-shape check removed or moved after the directory read (cheap-reject test); the secrets read once per channel
// instead of once (one-read test); the draft claim removed (one-draft test); a cap ignored or hard-coded (cap tests); the 24-hour event-age check removed (stale test); the
// Graph /me ownership check removed or compared loosely (ownership test); the page-taken sentence naming the page (taken test); the pending row not inserted before the Graph
// call, or the unique index dropped (double-send tests); a failed send left pending (retry-after-failure test).
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe('T-654 S1 audit: the webhook rejects cheaply, reads secrets once, drops stale events', () => {
  it('a missing or malformed signature header is a 401 BEFORE the directory, a transaction or a decrypt [kills: a reject placed after the channel read]', async () => {
    let directoryCalls = 0;
    let secretCalls = 0;
    const spy = {
      ...deps,
      directory: async () => {
        directoryCalls++;
        return [];
      },
      readSecrets: async () => {
        secretCalls++;
        return [];
      },
    };
    const raw = Buffer.from('{"object":"page","entry":[]}');
    for (const header of [null, '', 'sha256=abc', `sha256=${'g'.repeat(64)}`, `sha256=${'A'.repeat(64)}`, `md5=${'a'.repeat(64)}`, `sha256=${'a'.repeat(65)}`]) {
      expect((await receiveWebhook(raw, header, spy)).status, String(header)).toBe(401);
    }
    expect([directoryCalls, secretCalls]).toEqual([0, 0]);
    // a well-formed header does go on to the read (and is then refused for not matching anything)
    expect((await receiveWebhook(raw, `sha256=${'a'.repeat(64)}`, spy)).status).toBe(401);
    expect(directoryCalls).toBe(1);
  });

  it('every connected page secrets are read in ONE call, however many pages and organisations [kills: one transaction per channel]', async () => {
    const w1 = await world('one-read-a');
    const w2 = await world('one-read-b');
    const c1 = await connect(w1, w1.storeA);
    const c2 = await connect(w1, w1.storeB);
    const c3 = await connect(w2, w2.storeA);
    let calls = 0;
    const counting = {
      ...deps,
      readSecrets: async (rows: Parameters<typeof socialRepo.webhookSecrets>[0]) => {
        calls++;
        return socialRepo.webhookSecrets(rows);
      },
    };
    const raw = body(c3.pageId, [{ text: 'hi from org two' }]);
    const out = await receiveWebhook(raw, sign(raw, c3.secrets.appSecret), counting);
    expect(out.status).toBe(200);
    expect(calls).toBe(1);
    const hs = await verifyWebhookHandshake({ mode: 'subscribe', token: c1.secrets.verifyToken, challenge: '42' }, counting);
    expect(hs.ok).toBe(true);
    expect(calls).toBe(2);
    expect(c2.id).toBeTruthy();
  });

  it('an event stamped more than 24 hours ago is ignored and counted, never stored; one inside the window is stored [kills: a replayed old event stored and drafted]', async () => {
    const w = await world('stale');
    const c = await connect(w, w.storeA);
    const raw = body(c.pageId, [
      { text: 'ancient SECRET-OLD-TEXT', ts: Date.now() - 25 * 60 * 60 * 1000, psid: '8881' },
      { text: 'recent enough', ts: Date.now() - 23 * 60 * 60 * 1000, psid: '8882' },
    ]);
    const out = await receiveWebhook(raw, sign(raw, c.secrets.appSecret), deps);
    expect(out.status === 200 && [out.stored, out.stale]).toEqual([1, 1]);
    expect((await messageRows(w.orgId)).map((m) => m.body)).toEqual(['recent enough']);
  });
});

describe('T-654 S1 audit: the drafter cost and storage caps', () => {
  const today = () => toBusinessDate(new Date());
  const setRule = (w: World, key: string, value: string) => asOrg(w.orgId, (tx) => setBusinessRule(tx, w.admin, { key, value, effectiveFrom: today(), reason: 'test cap' } as never));
  const draftOnce = (w: World, conv: string, s = turns([{ text: 'Hi po!' }])) => draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http: s.http });
  const draftCount = async (w: World) => Number((await sql<{ n: string }[]>`select count(*)::text as n from social_messages where org_id = ${w.orgId} and kind = 'ai_draft'`)[0]!.n);

  it('a customer message is drafted ONCE: a second run for the same latest message makes no model call and no second draft [kills: a drafter that drafts on every trigger]', async () => {
    const w = await world('once');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'May pork po?');
    const s = turns([{ text: 'Hi po!' }]);
    expect((await draftOnce(w, conv, s)).drafted).toBe(true);
    const again = await draftOnce(w, conv, s);
    expect(again).toEqual({ drafted: false, reason: 'already' });
    expect(s.count()).toBe(1);
    expect(await draftCount(w)).toBe(1);
    // a NEW customer message is drafted again
    await inbound(w, c, 'and rice?');
    expect((await draftOnce(w, conv, s)).drafted).toBe(true);
    expect(await draftCount(w)).toBe(2);
  });

  it('over the hourly cap (a business rule, default 6) the message is stored with NO draft, the inbox says so, and no model call is made [kills: a cap ignored, hard-coded, or a refusal that stores nothing]', async () => {
    const w = await world('hourly');
    const c = await connect(w, w.storeA);
    await setRule(w, 'social.draft_cap_per_conversation_hour', '2');
    const conv = await inbound(w, c, 'one');
    const s = turns([{ text: 'Hi po!' }]);
    expect((await draftOnce(w, conv, s)).drafted).toBe(true);
    await inbound(w, c, 'two');
    expect((await draftOnce(w, conv, s)).drafted).toBe(true);
    await inbound(w, c, 'three SPAMMED TEXT');
    const third = await draftOnce(w, conv, s);
    expect(third).toEqual({ drafted: false, reason: 'hourly_limit' });
    expect(s.count()).toBe(2);
    expect(await draftCount(w)).toBe(2);
    // the customer third message is stored, and the conversation view says why there is no draft
    expect((await messageRows(w.orgId)).filter((m) => m.direction === 'in').map((m) => m.body)).toEqual(['one', 'two', 'three SPAMMED TEXT']);
    const view = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    expect(view.draft).toBeNull();
    expect(view.draftNote).toBe('No AI draft: the hourly limit was reached.');
    // raising the rule lets the NEXT message be drafted (the number is read from the rule, not written in code)
    await setRule(w, 'social.draft_cap_per_conversation_hour', '3');
    await inbound(w, c, 'four');
    expect((await draftOnce(w, conv, s)).drafted).toBe(true);
  });

  it('the default hourly cap is 6: the seventh message in an hour has no draft [kills: a default that is not 6]', async () => {
    const w = await world('hourly-default');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'm1');
    const s = turns([{ text: 'Hi po!' }]);
    const results: boolean[] = [];
    for (let i = 1; i <= 7; i++) {
      if (i > 1) await inbound(w, c, `m${i}`);
      results.push((await draftOnce(w, conv, s)).drafted);
    }
    expect(results).toEqual([true, true, true, true, true, true, false]);
  });

  it('over the per-page daily cap (rule, default 300) a message of ANOTHER customer on that page has no draft either; another page is unaffected [kills: a daily cap that is per conversation or ignored]', async () => {
    const w = await world('daily');
    const a = await connect(w, w.storeA);
    const b = await connect(w, w.storeB);
    await setRule(w, 'social.draft_cap_per_channel_day', '2');
    const s = turns([{ text: 'Hi po!' }]);
    const c1 = await inbound(w, a, 'q1', '9001');
    const c2 = await inbound(w, a, 'q2', '9002');
    const c3 = await inbound(w, a, 'q3', '9003');
    const other = await inbound(w, b, 'q on the other page', '9004');
    expect((await draftOnce(w, c1, s)).drafted).toBe(true);
    expect((await draftOnce(w, c2, s)).drafted).toBe(true);
    expect(await draftOnce(w, c3, s)).toEqual({ drafted: false, reason: 'daily_limit' });
    expect((await draftOnce(w, other, s)).drafted).toBe(true);
    const view = await asOrg(w.orgId, (tx) => getConversationView(tx, w.admin, c3));
    expect(view.draftNote).toBe('No AI draft: the daily limit for this page was reached.');
  });
});

describe('T-654 S1 audit: a page is connected only with its own token', () => {
  const attempt = (w: World, input: Parameters<typeof connectSocialChannel>[2], d: Parameters<typeof connectSocialChannel>[3] = deps) =>
    connectSocialChannel(runnerFor(w.orgId), w.admin, input, d).then(() => null, (e: unknown) => e);

  it('a token that belongs to another page, an unknown token, or a failing Graph call is refused and nothing is saved [kills: a connect that trusts the typed page id]', async () => {
    const w = await world('own');
    const s = secrets();
    const mine = uniquePageId();
    pageOfToken.set(s.pageToken, mine);
    const typed = uniquePageId(); // not the page the token is for
    const e1 = await attempt(w, { storeId: w.storeA, pageId: typed, pageName: 'Wrong id', ...s });
    expect(e1 instanceof RefusalError).toBe(true);
    expect((e1 as RefusalError).userMessage).toContain('belongs to another Facebook page (id ' + mine + ')');
    expect((e1 as RefusalError).userMessage).toContain('Paste the token made for page ' + typed);
    const e2 = await attempt(w, { storeId: w.storeA, pageId: mine, pageName: 'Unknown token', ...s, pageToken: 'EAAG-never-minted-token-1234567890' });
    expect(e2 instanceof RefusalError).toBe(true);
    expect((e2 as RefusalError).userMessage).toContain('Facebook refused this token (error 190)');
    const down: HttpClient = async () => {
      throw new Error('network down');
    };
    const e3 = await attempt(w, { storeId: w.storeA, pageId: mine, pageName: 'Graph down', ...s }, { ...deps, http: down });
    expect(e3 instanceof RefusalError).toBe(true);
    expect((e3 as RefusalError).userMessage).toContain('could not reach Facebook (reason: network error)');
    expect((await sql`select id from social_channels where org_id = ${w.orgId}`).length).toBe(0);
    // the right token for the right page connects
    expect(await attempt(w, { storeId: w.storeA, pageId: mine, pageName: 'Right', ...s })).toBeNull();
  });

  it('the Graph check sends the token as a header on GET /me?fields=id and never in the URL [kills: a token leaked into a logged URL]', async () => {
    const w = await world('own-wire');
    const s = secrets();
    const pageId = uniquePageId();
    const seen: { url: string; method?: string; auth?: string }[] = [];
    const http: HttpClient = async (req) => {
      seen.push({ url: req.url, ...(req.method ? { method: req.method } : {}), ...(req.headers.authorization ? { auth: req.headers.authorization } : {}) });
      return { status: 200, body: JSON.stringify({ id: pageId }) };
    };
    expect(await attempt(w, { storeId: w.storeA, pageId, pageName: 'Wire', ...s }, { ...deps, http })).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe('GET');
    expect(seen[0]!.url).toMatch(/\/me\?fields=id$/);
    expect(seen[0]!.url).not.toContain(s.pageToken);
    expect(seen[0]!.auth).toBe(`Bearer ${s.pageToken}`);
  });

  it('a page that is already connected (here or in another organisation) gets ONE sentence that does not say it exists elsewhere [kills: a message that reveals another org page]', async () => {
    const w1 = await world('taken-a');
    const w2 = await world('taken-b');
    const first = await connect(w1, w1.storeA);
    // a second org that genuinely holds a token for the same page id gets the same plain sentence as the same org
    const s = secrets();
    pageOfToken.set(s.pageToken, first.pageId);
    const other = await attempt(w2, { storeId: w2.storeA, pageId: first.pageId, pageName: 'Dup', ...s });
    const same = await attempt(w1, { storeId: w1.storeB, pageId: first.pageId, pageName: 'Dup', ...s });
    for (const e of [other, same]) {
      expect(e instanceof RefusalError).toBe(true);
      expect((e as RefusalError).userMessage).toBe('This page cannot be connected.');
      expect(JSON.stringify([(e as RefusalError).userMessage, (e as Error).message])).not.toMatch(/already|another|elsewhere|organi[sz]ation/i);
    }
    expect((await sql`select id from social_channels where org_id = ${w2.orgId}`).length).toBe(0);
  });
});

describe('T-654 S1 audit: Send cannot double-send', () => {
  const outRows = (orgId: string) => sql<{ send_status: string; external_message_id: string | null; sent_at: Date | null }[]>`select send_status, external_message_id, sent_at from social_messages where org_id = ${orgId} and direction = 'out' and kind = 'message' order by created_at, id`;

  it('two Sends at the same moment reach Meta ONCE: the second is refused by the pending row [kills: no pending row before the Graph call, or a missing unique index]', async () => {
    const w = await world('dbl');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    let sends = 0;
    const slow: HttpClient = async () => {
      sends++;
      await new Promise((r) => setTimeout(r, 300));
      return { status: 200, body: JSON.stringify({ message_id: 'mid-1' }) };
    };
    const results = await Promise.allSettled([
      sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'Yes po!' }, { ...deps, http: slow }),
      sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'Yes po!' }, { ...deps, http: slow }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason instanceof RefusalError).toBe(true);
    expect((rejected.reason as RefusalError).userMessage).toMatch(/still being sent/);
    expect(sends).toBe(1);
    expect((await outRows(w.orgId)).map((r) => r.send_status)).toEqual(['sent']);
  });

  it('the pending row exists while Meta is being called, and becomes sent with the Meta message id [kills: a row written only after the call]', async () => {
    const w = await world('pend');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    let during: string[] = [];
    const watching: HttpClient = async () => {
      during = (await outRows(w.orgId)).map((r) => r.send_status);
      return { status: 200, body: JSON.stringify({ message_id: 'mid-77' }) };
    };
    await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'Yes po!' }, { ...deps, http: watching });
    expect(during).toEqual(['pending']);
    const rows = await outRows(w.orgId);
    expect(rows).toHaveLength(1);
    expect([rows[0]!.send_status, rows[0]!.external_message_id, rows[0]!.sent_at !== null]).toEqual(['sent', 'mid-77', true]);
  });

  it('a failed DB write AFTER Meta accepted leaves the row pending, so a retry is refused and Meta is not called again [kills: a retry that double-sends]', async () => {
    const w = await world('retry');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    const g = fakeGraph({ status: 200, body: { message_id: 'mid-9' } });
    const real = runnerFor(w.orgId);
    let n = 0;
    const flaky: typeof real = (fn) => {
      n++;
      if (n === 2) return Promise.reject(new Error('connection lost while confirming'));
      return real(fn);
    };
    const first = await sendReply(flaky, w.manager, { conversationId: conv, body: 'Yes po!' }, { ...deps, http: g.http }).then(() => null, (e: unknown) => e);
    expect(first).toBeInstanceOf(Error);
    expect(g.calls).toHaveLength(1);
    expect((await outRows(w.orgId)).map((r) => r.send_status)).toEqual(['pending']);
    const retry = await sendReply(real, w.manager, { conversationId: conv, body: 'Yes po!' }, { ...deps, http: g.http }).then(() => null, (e: unknown) => e);
    expect(retry instanceof RefusalError).toBe(true);
    expect((retry as RefusalError).userMessage).toMatch(/Look at the conversation on Facebook/);
    expect(g.calls).toHaveLength(1);
    // the screen lists the pending reply as "not confirmed", never as sent
    const view = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    expect(view.messages.filter((m) => m.direction === 'out').map((m) => m.sendStatus)).toEqual(['pending']);
  });

  it('a send Meta REFUSES marks the row failed (not listed) and the next Send is allowed [kills: a failed send left pending forever]', async () => {
    const w = await world('failed-retry');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    const bad = await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'Try one' }, { ...deps, http: fakeGraph({ status: 400, body: {} }).http }).then(() => null, (e: unknown) => e);
    expect(bad instanceof RefusalError).toBe(true);
    expect((await outRows(w.orgId)).map((r) => r.send_status)).toEqual(['failed']);
    const view = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    expect(view.messages.filter((m) => m.direction === 'out')).toEqual([]);
    const good = await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'Try two' }, { ...deps, http: fakeGraph({ status: 200, body: { message_id: 'ok-1' } }).http });
    expect(good.messageId).toBeTruthy();
    expect((await outRows(w.orgId)).map((r) => r.send_status)).toEqual(['failed', 'sent']);
  });
});

describe('T-654 S1 re-audit: an unconfirmed send, settled by a person', () => {
  const outRows = (orgId: string) => sql<{ id: string; send_status: string; external_message_id: string | null; sent_at: Date | null }[]>`select id, send_status, external_message_id, sent_at from social_messages where org_id = ${orgId} and direction = 'out' and kind = 'message' order by created_at, id`;
  /** Makes every pending reply of the org older than the 60 seconds a person must wait before settling it by hand (the age is judged by the database clock). */
  const ageOut = (orgId: string) => sql`update social_messages set created_at = now() - interval '2 minutes' where org_id = ${orgId} and send_status = 'pending'`;
  const timesOut: HttpClient = async () => {
    throw new Error('timeout after 15000ms');
  };

  it('a Graph timeout or network error leaves the row PENDING with the "could not confirm" sentence, and a second Send is refused: no double send [kills: a timeout reported as "nothing was sent"]', async () => {
    const w = await world('ambig');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    const run = runnerFor(w.orgId);
    const first = await sendReply(run, w.manager, { conversationId: conv, body: 'Yes po!' }, { ...deps, http: timesOut }).then(() => null, (e: unknown) => e);
    expect(first instanceof RefusalError).toBe(true);
    expect((first as RefusalError).userMessage).toBe('We could not confirm this reply reached Facebook. Check the chat on Facebook, then mark it below.');
    expect((await outRows(w.orgId)).map((r) => r.send_status)).toEqual(['pending']);
    const g = fakeGraph({ status: 200, body: { message_id: 'm-again' } });
    const second = await sendReply(run, w.manager, { conversationId: conv, body: 'Yes po!' }, { ...deps, http: g.http }).then(() => null, (e: unknown) => e);
    expect((second as RefusalError).userMessage).toMatch(/Look at the conversation on Facebook/);
    expect(g.calls).toHaveLength(0);
    const view = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    expect(view.hasPendingSend).toBe(true);
  });

  it('when marking a refused send as failed itself throws, the row stays pending, the sentence is plain, and neither the sentence nor the log holds the DB error or the customer text [kills: a raw DB error on screen; a log with the reply]', async () => {
    const w = await world('markfail');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    const real = runnerFor(w.orgId);
    let n = 0;
    const flaky: typeof real = (fn) => {
      n++;
      if (n === 2) return Promise.reject(new Error('deadlock detected on social_messages SECRETLEAK'));
      return real(fn);
    };
    const warn = vi.spyOn(logger, 'warn');
    try {
      const e = await sendReply(flaky, w.manager, { conversationId: conv, body: 'a private reply text' }, { ...deps, http: fakeGraph({ status: 400, body: {} }).http }).then(() => null, (x: unknown) => x);
      expect(e instanceof RefusalError).toBe(true);
      expect((e as RefusalError).userMessage).toMatch(/could not confirm/);
      expect(String((e as RefusalError).userMessage)).not.toMatch(/deadlock|SECRETLEAK/);
      expect((await outRows(w.orgId)).map((r) => r.send_status)).toEqual(['pending']);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain('a private reply text');
      expect(logged).not.toContain('SECRETLEAK');
    } finally {
      warn.mockRestore();
    }
  });

  it('"It reached Facebook" sets sent with a time, "It did not reach Facebook" sets failed and Send works again; both are audited; nothing pending is refused [kills: a resolve that does not change the row; an unaudited resolve]', async () => {
    const w = await world('resolve');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    const run = runnerFor(w.orgId);
    await sendReply(run, w.manager, { conversationId: conv, body: 'One' }, { ...deps, http: timesOut }).catch(() => null);
    await ageOut(w.orgId);
    const at = new Date('2030-01-02T03:04:05.000Z');
    expect(await asOrg(w.orgId, (tx) => resolvePendingSend(tx, w.manager, { conversationId: conv, outcome: 'sent' }, at))).toEqual({ resolved: 'sent' });
    const [one] = await outRows(w.orgId);
    expect([one!.send_status, one!.sent_at?.toISOString()]).toEqual(['sent', at.toISOString()]);
    // nothing is pending now
    const none = await asOrg(w.orgId, (tx) => resolvePendingSend(tx, w.manager, { conversationId: conv, outcome: 'sent' })).then(() => null, (e: unknown) => e);
    expect(none instanceof RefusalError).toBe(true);
    // a second reply stuck pending, settled as NOT sent
    await sendReply(run, w.manager, { conversationId: conv, body: 'Two' }, { ...deps, http: timesOut }).catch(() => null);
    await ageOut(w.orgId);
    expect(await asOrg(w.orgId, (tx) => resolvePendingSend(tx, w.manager, { conversationId: conv, outcome: 'not_sent' }))).toEqual({ resolved: 'not_sent' });
    expect((await outRows(w.orgId)).map((r) => r.send_status)).toEqual(['sent', 'failed']);
    const ok = await sendReply(run, w.manager, { conversationId: conv, body: 'Three' }, { ...deps, http: fakeGraph({ status: 200, body: { message_id: 'm3' } }).http });
    expect(ok.messageId).toBeTruthy();
    const audits = await sql<{ entity_id: string; before: unknown; after: unknown }[]>`select entity_id, before, after from audit_log where org_id = ${w.orgId} and action = 'social_message.send_resolved' order by occurred_at, id`;
    expect(audits.map((a) => (a.after as { sendStatus: string }).sendStatus)).toEqual(['sent', 'failed']);
    expect(JSON.stringify(audits)).not.toMatch(/One|Two/);
  });

  it('a reply younger than 60 seconds cannot be settled and the page shows no buttons; older, it can [kills: a resolve of a send still in flight; a button shown for a young reply]', async () => {
    const w = await world('resolve-young');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'One' }, { ...deps, http: timesOut }).catch(() => null);
    for (const outcome of ['sent', 'not_sent'] as const) {
      const e = await asOrg(w.orgId, (tx) => resolvePendingSend(tx, w.manager, { conversationId: conv, outcome })).then(() => null, (x: unknown) => x);
      expect(e instanceof RefusalError).toBe(true);
      expect((e as RefusalError).userMessage).toBe('This reply is still being sent. Wait a minute, then check again.');
    }
    expect((await outRows(w.orgId)).map((r) => r.send_status)).toEqual(['pending']);
    const young = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    expect([young.hasPendingSend, young.pendingSendSettleable]).toEqual([true, false]);
    // 59 seconds is still too young; the age is the database's, not the app clock's (a far-future app clock changes nothing)
    await sql`update social_messages set created_at = now() - interval '59 seconds' where org_id = ${w.orgId} and send_status = 'pending'`;
    const far = new Date(Date.now() + 86_400_000);
    await expect(asOrg(w.orgId, (tx) => resolvePendingSend(tx, w.manager, { conversationId: conv, outcome: 'not_sent' }, far))).rejects.toBeInstanceOf(RefusalError);
    await ageOut(w.orgId);
    const old = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    expect(old.pendingSendSettleable).toBe(true);
    expect(await asOrg(w.orgId, (tx) => resolvePendingSend(tx, w.manager, { conversationId: conv, outcome: 'not_sent' }))).toEqual({ resolved: 'not_sent' });
  });

  it('when a person settled the row while the send was still in flight, the confirming write logs it and the send counts as done [kills: "pending reply is gone" shown to the user]', async () => {
    const w = await world('resolve-race');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    const settleMidFlight: HttpClient = async () => {
      await ageOut(w.orgId);
      await asOrg(w.orgId, (tx) => resolvePendingSend(tx, w.manager, { conversationId: conv, outcome: 'not_sent' }));
      return { status: 200, body: JSON.stringify({ message_id: 'm-late' }) };
    };
    const warn = vi.spyOn(logger, 'warn');
    try {
      const r = await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'a private reply text' }, { ...deps, http: settleMidFlight });
      expect(r.messageId).toBeTruthy();
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('a private reply text');
    } finally {
      warn.mockRestore();
    }
  });

  it('a 5xx, or a 2xx with no readable id, leaves the row pending (ambiguous) while a 4xx marks it failed [kills: a 5xx treated as nothing sent]', async () => {
    for (const [tag, reply, status] of [
      ['amb-500', { status: 500, body: {} }, 'pending'],
      ['amb-2xx', { status: 200, body: {} }, 'pending'],
      ['amb-400', { status: 400, body: {} }, 'failed'],
    ] as const) {
      const w = await world(tag);
      const c = await connect(w, w.storeA);
      const conv = await inbound(w, c, 'hi');
      await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'x' }, { ...deps, http: fakeGraph(reply).http }).catch(() => null);
      expect((await outRows(w.orgId)).map((r) => r.send_status), tag).toEqual([status]);
    }
  });

  it('resolving is refused without reply_social_messages at the conversation own store [kills: a resolve without the capability or at the wrong store]', async () => {
    const w = await world('resolve-auth');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hi');
    await sendReply(runnerFor(w.orgId), w.manager, { conversationId: conv, body: 'One' }, { ...deps, http: timesOut }).catch(() => null);
    await ageOut(w.orgId);
    await expect(asOrg(w.orgId, (tx) => resolvePendingSend(tx, w.staff, { conversationId: conv, outcome: 'sent' }))).rejects.toBeInstanceOf(AuthorizationError);
    // a manager of another organisation cannot even see it
    await expect(asOrg(w.other.orgId, (tx) => resolvePendingSend(tx, w.other.manager, { conversationId: conv, outcome: 'sent' }))).rejects.toThrow();
    expect((await outRows(w.orgId)).map((r) => r.send_status)).toEqual(['pending']);
  });
});

describe('T-654 S1 re-audit: the draft caps count attempts', () => {
  const today = () => toBusinessDate(new Date());
  const setRule = (w: World, key: string, value: string) => asOrg(w.orgId, (tx) => setBusinessRule(tx, w.admin, { key, value, effectiveFrom: today(), reason: 'test cap' } as never));
  const down: HttpClient = async () => ({ status: 500, body: '{}' });

  it('failed and empty model calls spend the hourly cap, though no ai_draft row was stored [kills: a cap that counts stored drafts only]', async () => {
    const w = await world('attempts');
    const c = await connect(w, w.storeA);
    await setRule(w, 'social.draft_cap_per_conversation_hour', '2');
    const conv = await inbound(w, c, 'one');
    const draft = (http: HttpClient) => draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http });
    expect(await draft(down)).toEqual({ drafted: false, reason: 'unavailable' });
    await inbound(w, c, 'two');
    expect(await draft(scripted([{ text: '' }]).http)).toEqual({ drafted: false, reason: 'empty' });
    await inbound(w, c, 'three');
    const s = scripted([{ text: 'Hi po!' }]);
    expect(await draft(s.http)).toEqual({ drafted: false, reason: 'hourly_limit' });
    expect(s.count()).toBe(0);
    expect(Number((await sql<{ n: string }[]>`select count(*)::text as n from social_messages where org_id = ${w.orgId} and kind = 'ai_draft'`)[0]!.n)).toBe(0);
  });

  it('the daily cap counts attempts across the page too [kills: a daily cap on stored drafts]', async () => {
    const w = await world('attempts-day');
    const c = await connect(w, w.storeA);
    await setRule(w, 'social.draft_cap_per_channel_day', '2');
    const a = await inbound(w, c, 'q1', '9101');
    const b = await inbound(w, c, 'q2', '9102');
    const d = await inbound(w, c, 'q3', '9103');
    const run = (conv: string, http: HttpClient) => draftReplyForConversation(runnerFor(w.orgId), w.orgId, conv, { masterKey: MASTER, http });
    expect((await run(a, down)).drafted).toBe(false);
    expect((await run(b, down)).drafted).toBe(false);
    const s = scripted([{ text: 'Hi po!' }]);
    expect(await run(d, s.http)).toEqual({ drafted: false, reason: 'daily_limit' });
    expect(s.count()).toBe(0);
  });
});

describe('T-654 S1 re-audit: connect and edit check the page token with no transaction open', () => {
  const idleInTx = async (): Promise<number> =>
    Number((await sql<{ n: string }[]>`select count(*)::text as n from pg_stat_activity where datname = current_database() and state like 'idle in transaction%' and pid <> pg_backend_pid()`)[0]!.n);

  it('the Graph call happens with no database transaction open, for connect and for edit [kills: the Graph call inside the transaction]', async () => {
    const w = await world('notx');
    const seen: number[] = [];
    const watching: HttpClient = async (req) => {
      seen.push(await idleInTx());
      return meGraph(req);
    };
    const s = secrets();
    const pageId = uniquePageId();
    pageOfToken.set(s.pageToken, pageId);
    const made = await connectSocialChannel(runnerFor(w.orgId), w.admin, { storeId: w.storeA, pageId, pageName: 'P', ...s }, { ...deps, http: watching });
    const fresh = secrets();
    pageOfToken.set(fresh.pageToken, pageId);
    await editSocialChannel(runnerFor(w.orgId), w.admin, { channelId: made.channelId, pageName: 'P2', pageToken: fresh.pageToken }, { ...deps, http: watching });
    expect(seen).toEqual([0, 0]);
  });

  it('editing with a NEW page token runs the same ownership check: another page token, an unknown one or a failing Graph is refused and nothing changes; the right one replaces [kills: an edit that stores any token]', async () => {
    const w = await world('edit-own');
    const c = await connect(w, w.storeA);
    const other = secrets();
    pageOfToken.set(other.pageToken, uniquePageId()); // a real token, for ANOTHER page
    const run = runnerFor(w.orgId);
    for (const pageToken of [other.pageToken, 'EAAG-never-minted-token-1234567890']) {
      const e = await editSocialChannel(run, w.admin, { channelId: c.id, pageName: 'Hijack', pageToken }, deps).then(() => null, (x: unknown) => x);
      expect(e instanceof RefusalError).toBe(true);
      expect((e as RefusalError).userMessage).toMatch(/belongs to another Facebook page|Facebook refused this token/);
    }
    const down: HttpClient = async () => {
      throw new Error('network down');
    };
    expect((await editSocialChannel(run, w.admin, { channelId: c.id, pageName: 'Hijack', pageToken: secrets().pageToken }, { ...deps, http: down }).then(() => null, (x: unknown) => x)) instanceof RefusalError).toBe(true);
    const [still] = await sql<{ page_name: string }[]>`select page_name from social_channels where id = ${c.id}`;
    expect(still!.page_name).not.toBe('Hijack');
    // a name-only edit needs no Graph call at all
    const none: HttpClient = async () => {
      throw new Error('must not be called');
    };
    expect((await editSocialChannel(run, w.admin, { channelId: c.id, pageName: 'Renamed' }, { ...deps, http: none })).replaced).toEqual([]);
    // the page own new token replaces
    const mine = secrets();
    pageOfToken.set(mine.pageToken, c.pageId);
    expect((await editSocialChannel(run, w.admin, { channelId: c.id, pageName: 'Renamed', pageToken: mine.pageToken }, deps)).replaced).toEqual(['page_token']);
  });
});

const clearWebhookDeliveries = (): void => {
  (globalThis as unknown as { __shareatWebhookDeliveries: unknown[] }).__shareatWebhookDeliveries.length = 0;
};
describe('T-664 webhook health: a stored delivery is recorded as accepted [kills: the record call removed from the success path]', () => {
  it('a good signature for a connected page records "accepted" with the stored count and no customer text', async () => {
    clearWebhookDeliveries();
    const w = await world('health');
    const c = await connect(w, w.storeA);
    const raw = body(c.pageId, [{ text: 'HEALTH-PRIVATE-TEXT', psid: '7701' }]);
    const out = await receiveWebhook(raw, sign(raw, c.secrets.appSecret), deps);
    expect(out.status).toBe(200);
    const row = recentWebhookDeliveries()[0]!;
    expect([row.outcome, row.stored, row.ignored]).toEqual(['accepted', 1, 0]);
    expect(JSON.stringify(row)).not.toContain('HEALTH-PRIVATE-TEXT');
  });
});

import { createHmac } from 'node:crypto';
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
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
  receiveWebhook,
  saveAiSettings,
  sendReply,
  setConversationDone,
  setSocialChannelStatus,
  verifyWebhookHandshake,
} from '@shareat/domain';
import { MASTER, asOrg, makeWorld, readyHub, runnerFor, scripted, toolTexts, type Turn, type World } from './t641-ask-world';

const sql = postgres(url, { max: 6 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const deps = { masterKey: MASTER };
let seq = 0;
const secrets = () => {
  const n = `${Date.now()}-${++seq}`;
  return { pageToken: `EAAG-page-token-${n}-ABCDEFGHIJKLMNOP`, appSecret: `appsecret${n}abcdef0123456789`, verifyToken: `verify-token-${n}-abc` };
};
const uniquePageId = () => `${Date.now()}${String(++seq).padStart(3, '0')}`;

interface Chan {
  id: string;
  pageId: string;
  storeId: string;
  secrets: ReturnType<typeof secrets>;
}
async function connect(w: World, storeId: string, who: World['admin'] = w.admin): Promise<Chan> {
  const s = secrets();
  const pageId = uniquePageId();
  const r = await asOrg(w.orgId, (tx) => connectSocialChannel(tx, who, { storeId, pageId, pageName: `Page ${pageId.slice(-4)}`, pageToken: s.pageToken, appSecret: s.appSecret, verifyToken: s.verifyToken }, deps));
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
            message: { mid: e.mid ?? `m_${Date.now()}_${++midSeq}`, ...(e.text !== undefined ? { text: e.text } : {}), ...(e.echo ? { is_echo: true } : {}), ...(e.attachments ? { attachments: e.attachments } : {}) },
          })),
        },
      ],
    }),
  );
}
const sign = (raw: Buffer, secret: string): string => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const countMessages = async (orgId: string): Promise<number> => Number((await sql<{ n: string }[]>`select count(*)::text as n from social_messages where org_id = ${orgId}`)[0]!.n);
const messageRows = (orgId: string) => sql<{ direction: string; kind: string; body: string; external_message_id: string | null }[]>`select direction, kind, body, external_message_id from social_messages where org_id = ${orgId} order by created_at, id`;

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
    const mine = await asOrg(w.orgId, (tx) => listInbox(tx, w.manager));
    expect(mine.map((r) => r.id)).toEqual([convA]);
    await expect(asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, convB))).rejects.toBeInstanceOf(AuthorizationError);
    const sneaky = fakeGraph({ status: 200, body: { message_id: 'x' } });
    await expect(sendReply(run, w.manager, { conversationId: convB, body: 'sneaky' }, { ...deps, http: sneaky.http })).rejects.toBeInstanceOf(AuthorizationError);
    // refused BEFORE the network: nothing reached Meta under another store's page token
    expect(sneaky.calls).toHaveLength(0);
    await expect(asOrg(w.orgId, (tx) => setConversationDone(tx, w.manager, { conversationId: convB, done: true }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => discardDraft(tx, w.manager, { conversationId: convB }))).rejects.toBeInstanceOf(AuthorizationError);
    // a manager of both stores sees both; staff with no grant sees none and is refused
    expect((await asOrg(w.orgId, (tx) => listInbox(tx, w.managerBoth))).map((r) => r.id).sort()).toEqual([convA, convB].sort());
    expect(await asOrg(w.orgId, (tx) => listInbox(tx, w.staff))).toEqual([]);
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
    const s1 = await sentence({ status: 500, body: { error: { message: `Invalid OAuth access token ${c.secrets.pageToken}`, code: 1 } } });
    expect(s1).toMatch(/did not accept/);
    expect(s1).not.toContain(c.secrets.pageToken);
    expect(await sentence({ status: 400, body: { error: { message: 'x', code: 190 } } })).toMatch(/refused the page token/);
    expect(await sentence({ status: 400, body: { error: { message: 'x', code: 10, error_subcode: 2018278 } } })).toMatch(/24-hour/);
    expect(await sentence({ status: 200, body: { message_id: 'm' } }, '   ')).toMatch(/1 to 2000/);
    const outs = (await messageRows(w.orgId)).filter((m) => m.direction === 'out');
    expect(outs).toEqual([]);
  });

  it('a paused page cannot send; secrets are never in any reader output [kills: a send through a paused page; a list that selects the ciphertext]', async () => {
    const w = await world('secrets');
    const c = await connect(w, w.storeA);
    const conv = await inbound(w, c, 'hello');
    const listed = await asOrg(w.orgId, (tx) => listSocialChannels(tx, w.admin));
    const view = await asOrg(w.orgId, (tx) => getConversationView(tx, w.manager, conv));
    const inbox = await asOrg(w.orgId, (tx) => listInbox(tx, w.manager));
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
      asOrg(w.orgId, (tx) => connectSocialChannel(tx, who, { storeId: w.storeA, pageId: uniquePageId(), pageName: 'X', pageToken: s.pageToken, appSecret: s.appSecret, verifyToken: s.verifyToken }, deps));
    await expect(attempt(w.manager)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(attempt(w.staff)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => editSocialChannel(tx, w.manager, { channelId: c.id, pageName: 'Hacked' }, deps))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.manager, { channelId: c.id, status: 'paused' }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => purgeOldMessages(tx, w.manager))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => listSocialChannels(tx, w.manager))).rejects.toBeInstanceOf(AuthorizationError);
    // a blank secret box keeps the secret (the webhook still verifies with the OLD app secret); a typed one replaces it
    const keep = await asOrg(w.orgId, (tx) => editSocialChannel(tx, w.admin, { channelId: c.id, pageName: 'Renamed' }, deps));
    expect(keep.replaced).toEqual([]);
    const raw = body(c.pageId, [{ text: 'still verifies' }]);
    expect((await receiveWebhook(raw, sign(raw, c.secrets.appSecret), deps)).status).toBe(200);
    const fresh = secrets();
    const swap = await asOrg(w.orgId, (tx) => editSocialChannel(tx, w.admin, { channelId: c.id, pageName: 'Renamed', appSecret: fresh.appSecret }, deps));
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
    const old = await inbound(w, c, 'ancient customer text', '7771111', Date.now() - 200 * 24 * 60 * 60 * 1000);
    const fresh = await inbound(w, c, 'recent customer text', '7772222');
    await sql`update social_messages set created_at = now() - interval '200 days' where org_id = ${w.orgId} and conversation_id = ${old}`;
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

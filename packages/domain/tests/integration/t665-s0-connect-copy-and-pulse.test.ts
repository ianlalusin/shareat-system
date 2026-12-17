import { createHmac } from 'node:crypto';
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-665 S0 + S0b against real Postgres and a FAKE Graph API (no network).
 *
 * S0: a further page of an org connects with page id + token only; the app secret and verify token are copied server-side from the oldest ACTIVE page.
 * MUTANTS (each goes red): the copy skipped (the copied page's webhook signature fails to verify); the copy taken from any page rather than the oldest active one; the audit without
 * "copied from"; a secret in the audit payload or the return value; `authorize` removed from the copy path; one typed secret accepted alone.
 * S0b: the inbox pulse. MUTANTS: the store filter removed (the manager of store A sees store B's count); the capability check removed (staff get a pulse); `unanswered` counting
 * answered conversations; the newest time taken from an older row.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { AuthorizationError } from '@shareat/auth';
import { closeDb, RefusalError } from '@shareat/db';
import type { HttpClient } from '@shareat/ai';
import { canCopyAppSecrets, connectSocialChannel, inboxPulse, receiveWebhook, sendReply, setConversationDone, setSocialChannelStatus } from '@shareat/domain';
import { MASTER, asOrg, makeWorld, readyHub, runnerFor, type World } from './t641-ask-world';
import { uniqueStamp, uniqueStampDigits } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const pageOfToken = new Map<string, string>();
const meGraph: HttpClient = async (req) => {
  if (req.method === 'GET' && req.url.includes('/me?fields=id')) {
    const id = pageOfToken.get((req.headers.authorization ?? '').replace('Bearer ', ''));
    return id ? { status: 200, body: JSON.stringify({ id }) } : { status: 400, body: JSON.stringify({ error: { code: 190 } }) };
  }
  return { status: 500, body: '{}' };
};
const deps = { masterKey: MASTER, http: meGraph };
let seq = 0;
const uniquePageId = () => `${uniqueStampDigits()}`;
const secrets = () => {
  const n = `${uniqueStamp()}-${++seq}`;
  return { pageToken: `EAAG-page-token-${n}-ABCDEFGHIJKLMNOP`, appSecret: `appsecret${n}abcdef0123456789`, verifyToken: `verify-token-${n}-abc` };
};
async function world(tag: string): Promise<World> {
  const w = await makeWorld(sql, `t665-${tag}`);
  await readyHub(w);
  return w;
}
const sign = (raw: Buffer, secret: string): string => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
function body(pageId: string, text: string, psid: string): Buffer {
  return Buffer.from(JSON.stringify({ object: 'page', entry: [{ id: pageId, time: Date.now(), messaging: [{ sender: { id: psid }, recipient: { id: pageId }, timestamp: Date.now(), message: { mid: `m_${uniqueStamp()}_${++seq}`, text } }] }] }));
}
interface Chan {
  id: string;
  pageId: string;
  name: string;
  s: ReturnType<typeof secrets>;
}
/** The first page: the full form. */
async function connectFull(w: World, storeId: string, name: string): Promise<Chan> {
  const s = secrets();
  const pageId = uniquePageId();
  pageOfToken.set(s.pageToken, pageId);
  const r = await connectSocialChannel(runnerFor(w.orgId), w.admin, { storeId, pageId, pageName: name, ...s }, deps);
  return { id: r.channelId, pageId, name, s };
}
/** A further page: page id + token only. */
async function connectCopy(w: World, storeId: string, name: string, who: World['admin'] = w.admin): Promise<Chan> {
  const s = secrets();
  const pageId = uniquePageId();
  pageOfToken.set(s.pageToken, pageId);
  const r = await connectSocialChannel(runnerFor(w.orgId), who, { storeId, pageId, pageName: name, pageToken: s.pageToken }, deps);
  return { id: r.channelId, pageId, name, s };
}
async function inbound(c: Chan, text: string, psid: string, appSecret: string): Promise<string> {
  const raw = body(c.pageId, text, psid);
  const out = await receiveWebhook(raw, sign(raw, appSecret), deps);
  if (out.status !== 200 || out.drafts.length === 0) throw new Error(`inbound was not stored (${out.status})`);
  return out.drafts[0]!.conversationId;
}
/** How many drafts a delivery produced (a 401 produces none). */
const drafted = (out: Awaited<ReturnType<typeof receiveWebhook>>): number => (out.status === 200 ? out.drafts.length : 0);
const attempt = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

describe('T-665 S0 connect another page with page id + token only', () => {
  it('the second page takes the first page\'s app secret: a webhook signed with it verifies for the new page [kills: the copy skipped]', async () => {
    const w = await world('copy');
    const first = await connectFull(w, w.storeA, 'SharEat Lipa');
    expect(await asOrg(w.orgId, (tx) => canCopyAppSecrets(tx, w.admin))).toBe(true);
    const second = await connectCopy(w, w.storeB, 'SharEat Malvar');
    // the new page's own secret was never typed: only the Meta app's secret (the first page's) opens its webhook
    await inbound(second, 'hello Malvar', '8880001', first.s.appSecret);
    const raw = body(second.pageId, 'forged', '8880002');
    expect((await receiveWebhook(raw, sign(raw, 'not-the-secret-at-all'), deps)).status).toBe(401);
    // the stored secrets are the SAME values but sealed for the new row (a different ciphertext)
    const rows = await sql<{ id: string; app_secret_enc: string; verify_token_enc: string }[]>`select id, app_secret_enc, verify_token_enc from social_channels where org_id = ${w.orgId} order by created_at`;
    expect(rows).toHaveLength(2);
    expect(rows[1]!.app_secret_enc).not.toBe(rows[0]!.app_secret_enc);
    expect(rows[1]!.verify_token_enc).not.toBe(rows[0]!.verify_token_enc);
  });

  it('the copy is audited "copied from <page name>" and no secret is in the return value or the audit payload [kills: an audit without the source; a secret leaked]', async () => {
    const w = await world('audit');
    const first = await connectFull(w, w.storeA, 'SharEat Lipa');
    const s = secrets();
    const pageId = uniquePageId();
    pageOfToken.set(s.pageToken, pageId);
    const ret = await connectSocialChannel(runnerFor(w.orgId), w.admin, { storeId: w.storeB, pageId, pageName: 'SharEat Malvar', pageToken: s.pageToken }, deps);
    const audits = await sql<{ after: unknown }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'social_channel.connected' and entity_id = ${ret.channelId}`;
    expect(audits).toHaveLength(1);
    const text = JSON.stringify(audits[0]!.after) + JSON.stringify(ret);
    expect(text).toContain('copied from SharEat Lipa');
    for (const secret of [first.s.appSecret, first.s.verifyToken, s.pageToken]) expect(text).not.toContain(secret);
  });

  it('the copy comes from the OLDEST ACTIVE page: a paused first page is skipped; with no active page nothing can be copied and both secrets are asked [kills: a copy from any page]', async () => {
    const w = await world('oldest');
    const first = await connectFull(w, w.storeA, 'First Page');
    const second = await connectFull(w, w.storeA, 'Second Page');
    // two active pages: a third takes the OLDEST one's secret, not the newest's
    const mid = await connectCopy(w, w.storeB, 'Mid Page');
    const midRaw = body(mid.pageId, 'hi', '8880010');
    expect(drafted(await receiveWebhook(midRaw, sign(midRaw, first.s.appSecret), deps))).toBe(1);
    const midRaw2 = body(mid.pageId, 'hi', '8880011');
    expect(drafted(await receiveWebhook(midRaw2, sign(midRaw2, second.s.appSecret), deps))).toBe(0);
    await asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.admin, { channelId: first.id, status: 'paused' }));
    const third = await connectCopy(w, w.storeB, 'Third Page');
    // third carries SECOND's secret (the oldest active), not first's
    await inbound(third, 'hi', '8880003', second.s.appSecret);
    const raw = body(third.pageId, 'hi', '8880004');
    const wrong = await receiveWebhook(raw, sign(raw, first.s.appSecret), deps);
    expect(drafted(wrong)).toBe(0);
    const aud = await sql<{ after: { copiedFrom?: string } }[]>`select after from audit_log where org_id = ${w.orgId} and entity_id = ${third.id}`;
    expect(aud[0]!.after.copiedFrom).toBe('copied from Second Page');
    // every page paused: nothing to copy, so the four-field attempt is refused, naming what is missing
    await asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.admin, { channelId: second.id, status: 'paused' }));
    await asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.admin, { channelId: third.id, status: 'paused' }));
    await asOrg(w.orgId, (tx) => setSocialChannelStatus(tx, w.admin, { channelId: mid.id, status: 'paused' }));
    expect(await asOrg(w.orgId, (tx) => canCopyAppSecrets(tx, w.admin))).toBe(false);
    const e = await attempt(connectCopy(w, w.storeB, 'Fourth'));
    expect(e instanceof RefusalError).toBe(true);
  });

  it('the first page of an org still needs all five facts; typing only one of the two secrets is refused [kills: one secret accepted alone]', async () => {
    const w = await world('first');
    expect(await asOrg(w.orgId, (tx) => canCopyAppSecrets(tx, w.admin))).toBe(false);
    const s = secrets();
    const pageId = uniquePageId();
    pageOfToken.set(s.pageToken, pageId);
    const base = { storeId: w.storeA, pageId, pageName: 'Only', pageToken: s.pageToken };
    expect(await attempt(connectSocialChannel(runnerFor(w.orgId), w.admin, base, deps))).toBeInstanceOf(RefusalError);
    expect(await attempt(connectSocialChannel(runnerFor(w.orgId), w.admin, { ...base, appSecret: s.appSecret }, deps))).toBeInstanceOf(RefusalError);
    expect(await attempt(connectSocialChannel(runnerFor(w.orgId), w.admin, { ...base, verifyToken: s.verifyToken }, deps))).toBeInstanceOf(RefusalError);
    expect((await sql`select 1 from social_channels where org_id = ${w.orgId}`).length).toBe(0);
    // with a working page present, typing only one secret is refused too (not silently ignored)
    await connectFull(w, w.storeA, 'Working');
    expect(await attempt(connectSocialChannel(runnerFor(w.orgId), w.admin, { ...base, appSecret: s.appSecret }, deps))).toBeInstanceOf(RefusalError);
    // and the full form still works for a page of a NEW Meta app
    expect(await attempt(connectSocialChannel(runnerFor(w.orgId), w.admin, { ...base, appSecret: s.appSecret, verifyToken: s.verifyToken }, deps))).toBeNull();
  });

  it('the copy path is refused without the manage capability, and so is asking whether a copy is possible [kills: authorize removed from the copy path]', async () => {
    const w = await world('cap');
    await connectFull(w, w.storeA, 'Working');
    await expect(connectCopy(w, w.storeB, 'By manager', w.manager)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(connectCopy(w, w.storeB, 'By staff', w.staff)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(w.orgId, (tx) => canCopyAppSecrets(tx, w.manager))).rejects.toBeInstanceOf(AuthorizationError);
    expect((await sql`select 1 from social_channels where org_id = ${w.orgId}`).length).toBe(1);
  });
});

describe('T-665 S0b the inbox pulse', () => {
  it('counts open conversations waiting for an answer, only for the person\'s own stores; a person with no store gets nothing [kills: no store filter; no capability check]', async () => {
    const w = await world('pulse');
    const a = await connectFull(w, w.storeA, 'Page A');
    const b = await connectCopy(w, w.storeB, 'Page B');
    const empty = await asOrg(w.orgId, (tx) => inboxPulse(tx, w.manager));
    expect(empty).toEqual({ latestInboundAt: null, unanswered: 0 });
    const convA1 = await inbound(a, 'A one', '5550001', a.s.appSecret);
    await inbound(a, 'A two', '5550002', a.s.appSecret);
    await inbound(b, 'B one', '5550003', a.s.appSecret);
    const mine = await asOrg(w.orgId, (tx) => inboxPulse(tx, w.manager));
    expect(mine!.unanswered).toBe(2);
    expect((await asOrg(w.orgId, (tx) => inboxPulse(tx, w.managerBoth)))!.unanswered).toBe(3);
    expect(await asOrg(w.orgId, (tx) => inboxPulse(tx, w.staff))).toBeNull();
    // no message text anywhere in it
    expect(JSON.stringify(mine)).not.toMatch(/A one|A two|B one/);
    // answering one: the count drops [kills: unanswered counting answered conversations]
    const graph: HttpClient = async () => ({ status: 200, body: JSON.stringify({ recipient_id: '5550001', message_id: `m_out_${uniqueStamp()}` }) });
    await sendReply(runnerFor(w.orgId), w.manager, { conversationId: convA1, body: 'Hello po' }, { ...deps, http: graph });
    expect((await asOrg(w.orgId, (tx) => inboxPulse(tx, w.manager)))!.unanswered).toBe(1);
    // marking one done drops it too
    const other = (await sql<{ id: string }[]>`select id from social_conversations where org_id = ${w.orgId} and external_user_id = '5550002'`)[0]!.id;
    await asOrg(w.orgId, (tx) => setConversationDone(tx, w.manager, { conversationId: other, done: true }));
    expect((await asOrg(w.orgId, (tx) => inboxPulse(tx, w.manager)))!.unanswered).toBe(0);
  });

  it('the newest customer-message time moves when a new message arrives, and store B\'s message does not move store A\'s time [kills: a time from an older row or from another store]', async () => {
    const w = await world('time');
    const a = await connectFull(w, w.storeA, 'Page A');
    const b = await connectCopy(w, w.storeB, 'Page B');
    await inbound(a, 'first', '6660001', a.s.appSecret);
    const t1 = (await asOrg(w.orgId, (tx) => inboxPulse(tx, w.manager)))!.latestInboundAt;
    expect(t1).not.toBeNull();
    await new Promise((r) => setTimeout(r, 15));
    await inbound(b, 'other store', '6660002', a.s.appSecret);
    expect((await asOrg(w.orgId, (tx) => inboxPulse(tx, w.manager)))!.latestInboundAt).toBe(t1);
    await new Promise((r) => setTimeout(r, 15));
    await inbound(a, 'second', '6660003', a.s.appSecret);
    const t2 = (await asOrg(w.orgId, (tx) => inboxPulse(tx, w.manager)))!.latestInboundAt;
    expect(new Date(t2!).getTime()).toBeGreaterThan(new Date(t1!).getTime());
  });

  it('a DONE conversation is not counted as waiting but its message time still moves the newest time [kills: counting done conversations; the time taken from open ones only]', async () => {
    const w = await world('doneTime');
    const a = await connectFull(w, w.storeA, 'Page A');
    await inbound(a, 'open one', '7770001', a.s.appSecret);
    await new Promise((r) => setTimeout(r, 15));
    await inbound(a, 'will be done', '7770002', a.s.appSecret);
    const before = (await asOrg(w.orgId, (tx) => inboxPulse(tx, w.manager)))!;
    expect(before.unanswered).toBe(2);
    const done = (await sql<{ id: string }[]>`select id from social_conversations where org_id = ${w.orgId} and external_user_id = '7770002'`)[0]!.id;
    await asOrg(w.orgId, (tx) => setConversationDone(tx, w.manager, { conversationId: done, done: true }));
    const after = (await asOrg(w.orgId, (tx) => inboxPulse(tx, w.manager)))!;
    expect(after.unanswered).toBe(1);
    expect(after.latestInboundAt).toEqual(before.latestInboundAt); // the newest message was in the done conversation
  });
});

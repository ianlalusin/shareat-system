import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { encryptSecret } from '@shareat/ai';
import { receiveWebhook } from '../../src/social/inbound';
import { secretContext } from '../../src/social/channels';
import { describeWebhookDelivery, recentWebhookDeliveries, recordWebhookDelivery, WEBHOOK_HEALTH_CAP } from '../../src/social/webhook-health';

/**
 * T-664 - the webhook health buffer and the outcome reason receiveWebhook records.
 * MUTANTS (each goes red): the cap removed or changed (cap test); push instead of unshift (newest-first test); a body/signature field added to a row (field-list test);
 * the no-signature and signature-mismatch reasons swapped or merged (reason tests); the ignored page id not recorded (unconnected-page test); the record call removed from a branch.
 */
const MASTER = Buffer.alloc(32, 7);
const ORG = '00000000-0000-4000-8000-000000000001';
const CH = '00000000-0000-4000-8000-0000000000c1';
const APP_SECRET = 'appsecret0123456789abcdef';
const sign = (raw: Buffer, secret: string) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const deps = {
  masterKey: MASTER,
  directory: async () => [{ channelId: CH, orgId: ORG, platform: 'facebook' as const, externalPageId: '111', status: 'active' as const }],
  readSecrets: async () => [
    {
      channelId: CH,
      orgId: ORG,
      appSecretEnc: encryptSecret(APP_SECRET, MASTER, secretContext(ORG, CH, 'app_secret')),
      verifyTokenEnc: encryptSecret('verify-token-xyz', MASTER, secretContext(ORG, CH, 'verify_token')),
    },
  ],
};
const payload = (pageId: string, ts: number) =>
  Buffer.from(
    JSON.stringify({
      object: 'page',
      entry: [{ id: pageId, time: ts, messaging: [{ sender: { id: 'psid1' }, recipient: { id: pageId }, timestamp: ts, message: { mid: 'm.1', text: 'SECRET-CUSTOMER-TEXT' } }] }],
    }),
  );

const clearWebhookDeliveries = (): void => {
  (globalThis as unknown as { __shareatWebhookDeliveries: unknown[] }).__shareatWebhookDeliveries.length = 0;
};

beforeEach(() => clearWebhookDeliveries());

describe('the ring buffer', () => {
  it('keeps the last 50, newest first [kills: no cap; push instead of unshift]', () => {
    for (let i = 0; i < 60; i++) recordWebhookDelivery({ outcome: 'accepted', stored: i, at: new Date(2026, 0, 1, 0, 0, i) });
    const rows = recentWebhookDeliveries();
    expect(WEBHOOK_HEALTH_CAP).toBe(50);
    expect(rows).toHaveLength(50);
    expect(rows[0]!.stored).toBe(59);
    expect(rows[49]!.stored).toBe(10);
  });

  it('a row has only the fields we meant: no body, signature, token or secret [kills: a payload field added]', () => {
    recordWebhookDelivery({ outcome: 'accepted', stored: 1, ignored: 1, stale: 0, ignoredPageIds: ['9', '9', '8'] });
    const row = recentWebhookDeliveries()[0]!;
    expect(Object.keys(row).sort()).toEqual(['at', 'ignored', 'ignoredPageIds', 'outcome', 'stale', 'stored']);
    expect(row.ignoredPageIds).toEqual(['9', '8']);
  });

  it('the list handed out is a copy [kills: returning the live array]', () => {
    recordWebhookDelivery({ outcome: 'bad_body' });
    recentWebhookDeliveries().length = 0;
    expect(recentWebhookDeliveries()).toHaveLength(1);
  });
});

describe('receiveWebhook records why', () => {
  const raw = payload('111', Date.now());

  it('a missing header is no_signature [kills: reason merged with mismatch]', async () => {
    const out = await receiveWebhook(raw, null, deps);
    expect(out).toEqual({ status: 401, reason: 'no_signature' });
    expect(recentWebhookDeliveries()[0]!.outcome).toBe('no_signature');
  });

  it('a well-formed header under the wrong secret is signature_mismatch [kills: reason swapped]', async () => {
    const out = await receiveWebhook(raw, sign(raw, 'some-other-secret-0000'), deps);
    expect(out).toEqual({ status: 401, reason: 'signature_mismatch' });
    expect(recentWebhookDeliveries()[0]!.outcome).toBe('signature_mismatch');
  });

  it('a good signature on an unreadable body is bad_body', async () => {
    const junk = Buffer.from('not json');
    const out = await receiveWebhook(junk, sign(junk, APP_SECRET), deps);
    expect(out.status).toBe(400);
    expect(recentWebhookDeliveries()[0]!.outcome).toBe('bad_body');
  });

  it('a good signature for a page that is not connected is accepted with the page id ignored [kills: page id not recorded]', async () => {
    const other = payload('222', Date.now());
    const out = await receiveWebhook(other, sign(other, APP_SECRET), deps);
    expect(out.status === 200 && [out.stored, out.ignored]).toEqual([0, 1]);
    const row = recentWebhookDeliveries()[0]!;
    expect([row.outcome, row.ignored, row.ignoredPageIds]).toEqual(['accepted', 1, ['222']]);
    expect(describeWebhookDelivery(row)).toBe('Ignored: page id 222 is not connected or is paused');
  });

  it('a good signature for the connected page is accepted, and the row holds no customer text [kills: body recorded]', async () => {
    // an old event is counted as stale, so no database write is needed here (the stored path is in the integration file)
    const old = payload('111', Date.now() - 25 * 3600 * 1000);
    const out = await receiveWebhook(old, sign(old, APP_SECRET), deps);
    expect(out.status === 200 && out.stale).toBe(1);
    const row = recentWebhookDeliveries()[0]!;
    expect(row.outcome).toBe('accepted');
    expect(JSON.stringify(row)).not.toMatch(/SECRET-CUSTOMER-TEXT|sha256|appsecret/);
  });
});

describe('the words', () => {
  it('each outcome reads in plain words', () => {
    const base = { at: new Date(), stored: 0, ignored: 0, stale: 0, ignoredPageIds: [] as string[] };
    expect(describeWebhookDelivery({ ...base, outcome: 'accepted', stored: 1 })).toBe('Accepted: 1 message saved');
    expect(describeWebhookDelivery({ ...base, outcome: 'accepted', stored: 3 })).toBe('Accepted: 3 messages saved');
    expect(describeWebhookDelivery({ ...base, outcome: 'no_signature' })).toBe('Refused: no signature');
    expect(describeWebhookDelivery({ ...base, outcome: 'signature_mismatch' })).toBe(
      'Refused: the signature did not match the app secret saved here. Paste the App secret again (Meta: App settings > Basic).',
    );
    expect(describeWebhookDelivery({ ...base, outcome: 'bad_body' })).toBe('Facebook sent nothing we could read');
  });
});

import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@shareat/core/logger';
import { encryptSecret } from '@shareat/ai';
import { openWebhookSecrets, secretContext } from '../../src/social/channels';
import { receiveWebhook } from '../../src/social/inbound';
import { describeWebhookDelivery, recentWebhookDeliveries } from '../../src/social/webhook-health';

/**
 * T-663 R8 (DEF-973) - a Meta secret that cannot be opened used to make that page vanish from the map: every delivery was refused as a bad signature, with nothing in any log
 * and nothing on /settings/social. MUTANTS (each goes red): the empty catch restored (no warn line, nothing unreadable); the warn line carrying the ciphertext or the org;
 * the unreadable page recorded as "signature mismatch" instead of its own outcome.
 */
const MASTER = Buffer.alloc(32, 7);
const ORG = '00000000-0000-4000-8000-000000000001';
const GOOD = '00000000-0000-4000-8000-0000000000c1';
const BAD = '00000000-0000-4000-8000-0000000000c2';
const enc = (v: string, ch: string, kind: 'app_secret' | 'verify_token') => encryptSecret(v, MASTER, secretContext(ORG, ch, kind));
const readSecrets = async () => [
  { channelId: GOOD, orgId: ORG, appSecretEnc: enc('good-app-secret', GOOD, 'app_secret'), verifyTokenEnc: enc('good-token', GOOD, 'verify_token') },
  { channelId: BAD, orgId: ORG, appSecretEnc: 'not-a-ciphertext-CIPHERTEXT-MARKER', verifyTokenEnc: 'not-a-ciphertext-CIPHERTEXT-MARKER' },
];

beforeEach(() => (globalThis as unknown as { __shareatWebhookDeliveries: unknown[] }).__shareatWebhookDeliveries?.splice(0));
afterEach(() => vi.restoreAllMocks());

describe('openWebhookSecrets', () => {
  it('a ciphertext that cannot be opened is logged by channel id only, and returned as unreadable next to the readable one', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { secrets, unreadable } = await openWebhookSecrets(
      [
        { orgId: ORG, channelId: GOOD },
        { orgId: ORG, channelId: BAD },
      ],
      { masterKey: MASTER, readSecrets },
    );
    expect([...secrets.keys()]).toEqual([GOOD]);
    expect(unreadable).toEqual([BAD]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({ channelId: BAD }, 'social: channel secret unreadable');
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/CIPHERTEXT-MARKER|0000-4000-8000-000000000001/);
  });
});

describe('the webhook-health panel', () => {
  it('a delivery for a page whose secret cannot be read says so, not "signature mismatch"', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const raw = Buffer.from('{"object":"page","entry":[]}');
    const header = `sha256=${createHmac('sha256', 'anything').update(raw).digest('hex')}`;
    const out = await receiveWebhook(raw, header, {
      masterKey: MASTER,
      directory: async () => [{ channelId: BAD, orgId: ORG, platform: 'facebook' as const, externalPageId: '222', status: 'active' as const }],
      readSecrets: async () => [{ channelId: BAD, orgId: ORG, appSecretEnc: 'broken', verifyTokenEnc: 'broken' }],
    });
    expect(out.status).toBe(401);
    const row = recentWebhookDeliveries()[0]!;
    expect(row.outcome).toBe('secret_unreadable');
    expect(describeWebhookDelivery(row)).toBe("This page's saved secret cannot be read. Reconnect the page.");
  });
});

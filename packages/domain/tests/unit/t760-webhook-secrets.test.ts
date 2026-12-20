import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@shareat/core/logger';
import { encryptSecret } from '@shareat/ai';
import { openWebhookSecrets, secretContext } from '../../src/social/channels';
import { receiveWebhook, verifyWebhookHandshake } from '../../src/social/inbound';

/**
 * T-760 S-20 - a webhook POST opens each channel's app secret only (the verify token is for the GET handshake), and the handshake opens the verify token only. A saved verify token that
 * cannot be opened therefore does not stop a signed delivery, and the other way round. MUTANT: `which` ignored (both always opened) goes red on the "garbage" cases.
 */
const MASTER = Buffer.alloc(32, 9);
const ORG = '00000000-0000-4000-8000-000000000760';
const CH = '00000000-0000-4000-8000-0000000007c1';
const enc = (v: string, kind: 'app_secret' | 'verify_token') => encryptSecret(v, MASTER, secretContext(ORG, CH, kind));
const dirRow = { channelId: CH, orgId: ORG, platform: 'facebook' as const, externalPageId: '760', status: 'active' as const };
const rows = (o: { app?: string; verify?: string }) => async () => [{ channelId: CH, orgId: ORG, appSecretEnc: o.app ?? enc('the-app-secret', 'app_secret'), verifyTokenEnc: o.verify ?? enc('the-verify-token', 'verify_token') }];

afterEach(() => vi.restoreAllMocks());

describe('openWebhookSecrets only opens what the call needs', () => {
  it('app mode opens the app secret and leaves the verify token null, even when its ciphertext is garbage [kills: both always opened]', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { secrets, unreadable } = await openWebhookSecrets([{ orgId: ORG, channelId: CH }], { masterKey: MASTER, readSecrets: rows({ verify: 'garbage' }) }, 'app');
    expect(secrets.get(CH)).toEqual({ appSecret: 'the-app-secret', verifyToken: null });
    expect(unreadable).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
  it('verify mode opens the verify token and leaves the app secret null, even when its ciphertext is garbage', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { secrets, unreadable } = await openWebhookSecrets([{ orgId: ORG, channelId: CH }], { masterKey: MASTER, readSecrets: rows({ app: 'garbage' }) }, 'verify');
    expect(secrets.get(CH)).toEqual({ appSecret: null, verifyToken: 'the-verify-token' });
    expect(unreadable).toEqual([]);
  });
  it('the default still opens both', async () => {
    const { secrets } = await openWebhookSecrets([{ orgId: ORG, channelId: CH }], { masterKey: MASTER, readSecrets: rows({}) });
    expect(secrets.get(CH)).toEqual({ appSecret: 'the-app-secret', verifyToken: 'the-verify-token' });
  });
});

describe('the two webhook entry points', () => {
  const raw = Buffer.from('{"object":"page","entry":[]}');
  const sign = (secret: string) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

  it('a POST with a good signature is accepted although the saved verify token is unreadable [kills: a POST that decrypts the verify token]', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const out = await receiveWebhook(raw, sign('the-app-secret'), { masterKey: MASTER, directory: async () => [dirRow], readSecrets: rows({ verify: 'garbage' }) });
    expect(out.status).toBe(200);
  });
  it('a POST with a wrong signature is still refused', async () => {
    const out = await receiveWebhook(raw, sign('some-other-secret'), { masterKey: MASTER, directory: async () => [dirRow], readSecrets: rows({}) });
    expect(out.status).toBe(401);
  });
  it('the handshake answers with a good token although the saved app secret is unreadable, and refuses a wrong one [kills: a GET that decrypts the app secret]', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const deps = { masterKey: MASTER, directory: async () => [dirRow], readSecrets: rows({ app: 'garbage' }) };
    expect(await verifyWebhookHandshake({ mode: 'subscribe', token: 'the-verify-token', challenge: '12345' }, deps)).toEqual({ ok: true, challenge: '12345' });
    expect(await verifyWebhookHandshake({ mode: 'subscribe', token: 'nope', challenge: '12345' }, deps)).toEqual({ ok: false });
  });
});

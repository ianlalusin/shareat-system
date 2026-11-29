import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { customerLabel, formatWindowLeft, windowLabel } from '../src/app/inbox/lib';
import { GROUPS } from '../src/components/nav';
import { ROUTE_CAPABILITY } from '../src/lib/route-capability';
import { AUDIT_CATALOGUE } from '../../../packages/db/src/audit/catalogue';

/**
 * T-654 S1 - the inbox screens and the webhook door, as source and pure-helper tests (the behaviour against a database is in
 * packages/domain/tests/integration/t654-s1-social-inbox.test.ts).
 * MUTANTS (each goes red): a second file added under app/api/meta; the webhook without its size cap, its 401 or its `after()`; a secret box that is not a password box or is pre-filled;
 * the settings page reading a ciphertext column; the inbox route mapped to nothing; the countdown rounding up; the whole customer id shown.
 */
const SRC = join(__dirname, '..', 'src');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8').split('\r\n').join('\n');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

describe('the countdown and the labels', () => {
  it('rounds the time left DOWN to whole minutes, never promising more than there is [kills: a countdown that rounds up]', () => {
    expect(formatWindowLeft(3 * 3_600_000 + 12 * 60_000 + 59_000)).toBe('3h 12m');
    expect(formatWindowLeft(59 * 60_000 + 59_999)).toBe('59m');
    expect(formatWindowLeft(60 * 60_000)).toBe('1h 00m');
    expect(formatWindowLeft(59_999)).toBe('under a minute');
    expect(formatWindowLeft(0)).toBe('closed');
    expect(formatWindowLeft(-5)).toBe('closed');
  });
  it('says "Reply within ..." while open and "Window closed" after', () => {
    expect(windowLabel(true, 3 * 3_600_000 + 12 * 60_000)).toBe('Reply within 3h 12m');
    expect(windowLabel(false, 0)).toBe('Window closed');
  });
  it('shows a customer by name, else only the last 4 characters of the page-scoped id [kills: the whole id shown]', () => {
    expect(customerLabel('Ana Cruz', '7770001234')).toBe('Ana Cruz');
    expect(customerLabel(null, '7770001234')).toBe('Customer ····1234');
    expect(customerLabel('   ', '7770001234')).toBe('Customer ····1234');
    expect(customerLabel(null, '7770001234')).not.toContain('777000');
  });
});

describe('the webhook door', () => {
  const route = read('app/api/meta/webhook/route.ts');
  it('is the ONLY file under /api/meta [kills: a second public route under the Meta namespace]', () => {
    const files = walk(join(SRC, 'app', 'api', 'meta')).map((f) => f.slice(SRC.length + 1).split('\\').join('/'));
    expect(files).toEqual(['app/api/meta/webhook/route.ts']);
  });
  it('refuses a bad signature with 401 and a wrong handshake with 403, caps the body, and drafts only after the response [kills: a missing cap; a draft that blocks Meta]', () => {
    expect(route).toContain('export async function GET');
    expect(route).toContain('export async function POST');
    expect(route).toContain("status: 403");
    expect(route).toContain("status: 413");
    expect(route).toMatch(/out\.status === 401 \? 'Unauthorized'/);
    expect(route).toContain('MAX_WEBHOOK_BYTES');
    expect(route).toContain("req.headers.get('x-hub-signature-256')");
    expect(route).toMatch(/import \{ after \} from 'next\/server'/);
    expect(route.indexOf('await receiveWebhook(')).toBeLessThan(route.indexOf('after(async'));
    expect(route.indexOf('after(async')).toBeLessThan(route.indexOf("return new Response('EVENT_RECEIVED'"));
    expect(route).toContain("export const dynamic = 'force-dynamic'");
  });
  it('never logs a body, a text or a token: every log line carries only an error name [kills: customer text in a log]', () => {
    for (const line of route.split('\n').filter((l) => /logger\./.test(l))) {
      expect(line).not.toMatch(/raw|body|text|token|secret|message/i);
    }
  });
});

describe('the settings page never shows or pre-fills a secret', () => {
  const forms = read('app/settings/social/ChannelForms.tsx');
  const page = read('app/settings/social/page.tsx');
  const actions = read('app/settings/social/actions.ts');
  it('each secret box is a password box, uncontrolled and never pre-filled [kills: a secret in the markup]', () => {
    for (const rule of ['pageToken', 'appSecret', 'verifyToken']) {
      for (const set of ['SOCIAL_CHANNEL_RULES', 'SOCIAL_CHANNEL_EDIT_RULES']) {
        const tag = forms.split('\n').find((l) => l.includes(`nativeAttrs(${set}.${rule})`));
        expect(tag, `${set}.${rule}`).toBeDefined();
        expect(tag).toContain('type="password"');
        expect(tag).toContain('autoComplete="off"');
        expect(tag).not.toContain('defaultValue');
        expect(tag).not.toContain('value=');
      }
    }
  });
  it('the page reads channels through the secret-free list and says "set", and the actions keep no secret anywhere but the domain call [kills: a ciphertext read by the page]', () => {
    expect(page).toContain('listSocialChannels(');
    expect(page).not.toMatch(/Enc\b|_enc|getChannelSecrets|openChannelSecrets|decrypt/);
    expect(page).toContain('Page token: set ✓');
    const code = actions.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
    expect(code).not.toMatch(/keepTyping|logger|console\./);
    expect(actions).toContain('connectSocialChannel(');
  });
});

describe('the inbox is reachable only through its capability', () => {
  it('maps /inbox to reply_social_messages and /settings/social to manage_social_channels, and lists Inbox in the sidebar [kills: an unmapped screen]', () => {
    expect(ROUTE_CAPABILITY['/inbox']).toBe('reply_social_messages');
    expect(ROUTE_CAPABILITY['/settings/social']).toBe('manage_social_channels');
    expect(GROUPS.flatMap((g) => g.links).some((l) => l.href === '/inbox' && l.label === 'Inbox')).toBe(true);
  });
  it('the conversation page shows an unconfirmed reply as such, and says why there is no AI draft when a limit was reached', () => {
    const detail = read('app/inbox/[id]/page.tsx');
    expect(detail).toContain("m.sendStatus === 'pending'");
    expect(detail).toContain('view.draftNote');
  });
  it('the page shows "Sending…" instead of the two buttons until the reply is old enough, and the action accepts only sent or not_sent [kills: buttons on a young reply; an unknown outcome turned into not_sent]', () => {
    const detail = read('app/inbox/[id]/page.tsx');
    expect(detail).toMatch(/view\.hasPendingSend && !view\.pendingSendSettleable/);
    expect(detail).toMatch(/view\.hasPendingSend && view\.pendingSendSettleable/);
    expect(detail).toContain('Sending…');
    const actions = read('app/inbox/actions.ts');
    expect(actions).toContain("raw !== 'sent' && raw !== 'not_sent'");
    expect(actions).not.toMatch(/=== 'sent' \? 'sent' : 'not_sent'/);
  });
  it('the conversation page asks the domain for the view (which checks the conversation\'s own store) and takes no store from the request', () => {
    const detail = read('app/inbox/[id]/page.tsx');
    expect(detail).toContain('getConversationView(');
    expect(detail).not.toMatch(/storeId/);
    const actions = read('app/inbox/actions.ts');
    expect(actions).not.toMatch(/storeId/);
    expect(actions).toContain('sendReply(');
  });
  it('the reply form disables Send with the reason when blocked, and Discard asks first', () => {
    const form = read('app/inbox/ReplyForm.tsx');
    expect(form).toContain('blockedReason');
    expect(form).toMatch(/<Button variant="primary" disabled>/);
    // PR #399 audit: Send turns into a disabled "Sending…" button the moment the form is submitted (a second click cannot send a second copy)
    expect(form).toMatch(/<SubmitButton variant="primary" pendingLabel="Sending…">/);
    expect(read('components/feedback/SubmitButton.tsx')).toMatch(/useFormStatus/);
    expect(read('components/feedback/SubmitButton.tsx')).toMatch(/disabled=\{state\.disabled/);
    expect(read('app/inbox/[id]/page.tsx')).toMatch(/<ConfirmDestructive tier="confirm" quiet label="Discard draft"/);
    expect(read('app/settings/social/page.tsx')).toMatch(/<ConfirmDestructive[\s\S]*label="Purge old messages now"/);
  });
});

describe('the audit catalogue', () => {
  it('names the T-654 actions with the right scope and no free text', () => {
    const by = (a: string) => AUDIT_CATALOGUE.find((e) => e.action === a);
    expect(by('social_channel.connected')).toMatchObject({ scope: 'org', viewers: 'admin', owner: 'T-654' });
    expect(by('social_channel.updated')).toMatchObject({ scope: 'org', viewers: 'admin' });
    expect(by('social_channel.status_set')).toMatchObject({ scope: 'org' });
    expect(by('social_channel.drafter_person_created')).toMatchObject({ actor: 'system' });
    expect(by('social_message.sent')).toMatchObject({ scope: 'store', category: 'customer' });
    expect(by('social_message.discarded')).toMatchObject({ scope: 'store' });
    expect(by('social_message.purged')).toMatchObject({ scope: 'org' });
  });
});

describe('the repo reads a ciphertext in ONE place', () => {
  it('only getChannelSecrets selects the *_enc columns; the lists and getters name their columns without them [kills: a list that returns a ciphertext]', () => {
    const repo = readFileSync(join(__dirname, '..', '..', '..', 'packages', 'db', 'src', 'repo', 'social.ts'), 'utf8').split('\r\n').join('\n').replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/export interface [A-Za-z]+ \{[^}]*\}/g, '');
    const chunks = repo.split(/\nexport (?:async )?function /).slice(1);
    const withEnc = chunks.filter((c) => /pageTokenEnc|appSecretEnc|verifyTokenEnc/.test(c)).map((c) => c.split('(')[0]);
    expect(withEnc.sort()).toEqual(['getChannelSecrets', 'insertChannel', 'updateChannel', 'webhookSecrets']); // PR #399 audit: webhookSecrets is the webhook door's ONE batched read of the app-secret and verify-token ciphertexts (never the page token)
    expect(repo.slice(repo.indexOf('export async function webhookSecrets'), repo.indexOf('// Conversations and messages'))).not.toMatch(/pageTokenEnc/);
    const columns = repo.slice(repo.indexOf('const channelColumns'), repo.indexOf('};', repo.indexOf('const channelColumns')));
    expect(columns).not.toMatch(/Enc/);
  });
});

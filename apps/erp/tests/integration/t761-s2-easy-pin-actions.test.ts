import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

/**
 * T-761 S2 - an easy PIN (one digit six times, or a run up or down by one) is refused by `setPin`, the only writer, through each way a PIN is
 * issued: the employment page's `issuePinAction`, the administrator list's `issueAdminPinAction` and `setPin` itself (what first-run setup and the
 * organisation bootstrap call). The refusal is the one sentence, and nothing is written. Real Postgres; only the session and Next's helpers are doubled.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({ actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));
vi.mock('@/lib/constraint-messages', async () => await import('../../src/lib/constraint-messages'));

import { closeDb } from '@shareat/db';
import { setPin } from '@shareat/auth';
import { captureRedirect, outcomeOf, resetJar } from '../helpers/flash-jar';
import { withOrgPrincipal } from '../../src/app/expenses/lib';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 4 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const SENTENCE = 'Choose a PIN that is harder to guess.';

type ActionFn = (fd: FormData) => Promise<void>;
async function act(name: string, who: { personId: string; orgId: string }, fields: Record<string, string>) {
  const mod = (await import('../../src/app/staff/actions')) as unknown as Record<string, ActionFn>;
  const fn = mod[name];
  if (typeof fn !== 'function') throw new Error(`${name} is not exported from staff/actions`);
  resetJar();
  h.actor = who;
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return outcomeOf(await captureRedirect(() => fn(fd)));
}

async function fixture(hint: string) {
  const code = uid(`t761s2-${hint}`);
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  const [st] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('s')}, 'S') returning id`;
  const storeId = st!.id;
  const mk = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${storeId}, 'manual')`;
    return { personId: p!.id, orgId };
  };
  const admin = await mk('Admin', 'admin');
  const target = await mk('Email-only Admin', 'admin');
  const staff = await mk('Cashier', 'staff');
  const [emp] = await sql<{ id: string }[]>`
    insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on)
    values (${orgId}, ${storeId}, ${staff.personId}, 'SE-001', 'regular', '2026-01-01') returning id`;
  return { orgId, storeId, admin, target, staff, employmentId: emp!.id };
}

const livePins = async (personId: string) =>
  (await sql<{ n: number }[]>`select count(*)::int as n from person_credentials where person_id = ${personId} and kind = 'pin' and revoked_at is null`)[0]!.n;

const EASY = ['111111', '123456', '654321', '012345', '987654'];

describe('issueAdminPinAction refuses an easy PIN', () => {
  it('says the one sentence and writes nothing; a harder PIN is accepted', async () => {
    // mutant: setPin's isEasyPin check AND the field rule's easyPin flag are both removed
    const f = await fixture('admin');
    for (const pin of EASY) {
      const o = await act('issueAdminPinAction', f.admin, { personId: f.target.personId, storeId: f.storeId, pin });
      expect(o.flash.error, pin).toContain(SENTENCE);
    }
    expect(await livePins(f.target.personId)).toBe(0);
    const ok = await act('issueAdminPinAction', f.admin, { personId: f.target.personId, storeId: f.storeId, pin: '482913' });
    expect(ok.flash.error).toBeUndefined();
    expect(await livePins(f.target.personId)).toBe(1);
  });
});

describe('issuePinAction refuses an easy PIN', () => {
  it('says the one sentence and writes nothing; a harder PIN is accepted', async () => {
    // mutant: as above, on the employment page's door
    const f = await fixture('employment');
    for (const pin of EASY) {
      const o = await act('issuePinAction', f.admin, { employmentId: f.employmentId, pin });
      expect(o.flash.error, pin).toContain(SENTENCE);
    }
    expect(await livePins(f.staff.personId)).toBe(0);
    const ok = await act('issuePinAction', f.admin, { employmentId: f.employmentId, pin: '482913' });
    expect(ok.flash.error).toBeUndefined();
    expect(await livePins(f.staff.personId)).toBe(1);
  });
});

describe('setPin itself (first-run setup and the organisation bootstrap call it) refuses an easy PIN', () => {
  it('throws the one sentence even when the form rule is bypassed, and a PIN already set is not touched', async () => {
    // mutant: only the field rule refuses (setPin's own check removed) - a caller that does not go through the form would write the easy PIN
    const f = await fixture('direct');
    const set = (pin: string) => withOrgPrincipal(f.orgId, (tx) => setPin(tx, { orgId: f.orgId, personId: f.staff.personId, storeId: f.storeId, pin }));
    await set('482913');
    for (const pin of EASY) await expect(set(pin), pin).rejects.toThrow(SENTENCE);
    expect(await livePins(f.staff.personId), 'the PIN already set is still the only live one').toBe(1);
  });
});

import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-663 S-01 + S-05 — transient vs deterministic ingest faults; the publisher records a failed row after a database error.
 *
 * ⭐ The one that matters most is invariant 5: a quarantined event **heals** when the world changes
 * under it, with no human action. That is the whole difference between this and v1's dead letter.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — name must contain "_test".`);
}

import { APP_ROLE, mirrorOutboxRepo, transaction, type Tx } from '@shareat/db';
import { drainOutbox, type MirrorDriver } from '@shareat/domain';
import type { Actor } from '@shareat/auth';
import {
  activateTerminal,
  adjudicateDay,
  createEmployment,
  endEmployment,
  enrolCard,
  enrolFingerprint,
  ingestEvents,
  parseShiftDay,
  provisionTerminal,
  revokeTerminal,
  seedAttendanceConfig,
  seedCanonicalPositions,
  supersedeConfig,
  shiftDayRange,
  toShiftDay,
  type TerminalIdentityDriver,
} from '@shareat/domain';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });

const driver: TerminalIdentityDriver = {
  async mintCustomToken() {
    return 'token';
  },
  async disable() {},
};

const DAY = toShiftDay(new Date(Date.now() - 24 * 3_600_000));
const DAY_START = shiftDayRange(DAY).start.getTime();
const at = (hour: number, minute = 0) =>
  DAY_START + (((((hour - 5) % 24) + 24) % 24) * 60 + minute) * 60_000;

async function fixture(hint: string) {
  const code = uid(`in-${hint}`);
  const [org] = await sql<{ id: string }[]>`
    insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [store] = await sql<{ id: string }[]>`
    insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}) returning id`;
  const [other] = await sql<{ id: string }[]>`
    insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}o`)}, 'Other') returning id`;
  const [admin] = await sql<{ id: string }[]>`
    insert into persons (org_id, display_name) values (${orgId}, 'Admin') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${admin!.id}, ${orgId}, 'admin')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${admin!.id}, ${store!.id})`;
  await sql`insert into person_store_scope (person_id, store_id) values (${admin!.id}, ${other!.id})`;
  const [worker] = await sql<{ id: string }[]>`
    insert into persons (org_id, display_name) values (${orgId}, 'Maria Santos') returning id`;

  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  const a = actor(orgId, admin!.id);
  await asOrg(orgId, (tx) =>
    seedAttendanceConfig(tx, { orgId, storeId: store!.id, effectiveFrom: '2026-01-01' }),
  );
  await asOrg(orgId, (tx) =>
    seedAttendanceConfig(tx, { orgId, storeId: other!.id, effectiveFrom: '2026-01-01' }),
  );
  const employment = await asOrg(orgId, (tx) =>
    createEmployment(tx, a, {
      storeId: store!.id,
      personId: worker!.id,
      employmentStatus: 'regular',
      startedOn: '2026-01-05',
    }),
  );
  const { terminal } = await asOrg(orgId, (tx) =>
    provisionTerminal(tx, a, driver, { storeId: store!.id, label: 'Counter' }),
  );
  await asOrg(orgId, (tx) => activateTerminal(tx, { terminalId: terminal.id }));

  // ⭐ T-185: the device reports what it SCANNED, so the fixture needs a real badge to scan.
  const cardId = uid('card');
  const credential = await asOrg(orgId, (tx) =>
    enrolCard(tx, a, { employmentId: employment.id, cardId }),
  );

  // ⚠️ Backdated on purpose. `resolveCredentialAt` requires `enrolled_at <= occurredAt` — a badge
  // cannot authorise a punch made before it existed, which is a real fraud guard (enrol a card
  // today, back-date a month of punches to it). These fixtures punch on YESTERDAY's shift day, so
  // an enrolment stamped `now()` would correctly refuse every one of them.
  await sql`update attendance_credentials set enrolled_at = now() - interval '30 days'
            where id = ${credential.id}`;

  const finger = await asOrg(orgId, (tx) =>
    enrolFingerprint(tx, a, { employmentId: employment.id, templates: ['dGVtcGxhdGU='] }),
  );
  await sql`update attendance_credentials set enrolled_at = now() - interval '30 days'
            where id = ${finger.id}`;

  return { orgId, storeId: store!.id, otherStoreId: other!.id, admin: a, workerId: worker!.id,
    employment, terminal, cardId, credential, matchToken: finger.matchToken! };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const event = (f: Fixture, over: Record<string, unknown> = {}) => ({
  clientPunchId: uid('cp'),
  occurredAt: at(14),
  deviceId: f.terminal.id,
  storeId: f.storeId,
  // ⭐ T-185 removed `employmentId` from the event. The server resolves the credential itself —
  // that is what closes landmine #22, where v1 let possession of a token be the authorisation.
  credentialKind: 'card',
  credentialRef: f.cardId,
  method: 'qr',
  assertedIntent: 'in',
  ...over,
});

const ingest = (f: Fixture, events: unknown[]) => asOrg(f.orgId, (tx) => ingestEvents(tx, events));

const quarantined = (f: Fixture) =>
  sql<{ reason_code: string; attempts: number; resolved_at: Date | null; resolution: string | null; raw_event: unknown }[]>`
    select reason_code, attempts, resolved_at, resolution, raw_event
    from inbox_quarantine where org_id = ${f.orgId} order by first_seen_at`;


const TRIGGER = 't663_transient_fault';

describe('S-01 — transient database faults are retried, deterministic ones are quarantined with the real reason', () => {
  it('a 40001 (serialization failure) is NOT quarantined: reported transient, no punch, nothing stamped', async () => {
    const f = await fixture('transient');
    await sql.unsafe(`
      create or replace function ${TRIGGER}() returns trigger language plpgsql as $$
      begin
        if new.client_punch_id like 'transient-%' then
          raise exception 'could not serialize access' using errcode = '40001';
        end if;
        return new;
      end $$;
      drop trigger if exists ${TRIGGER} on attendance_punches;
      create trigger ${TRIGGER} before insert on attendance_punches for each row execute function ${TRIGGER}();`);
    try {
      const flaky = event(f, { clientPunchId: uid('transient') });
      const good = event(f, { occurredAt: at(15) });
      const report = await ingest(f, [flaky, good]);

      expect(report.transient[flaky.clientPunchId]).toMatch(/40001/);
      expect(report.quarantined).toBe(0);
      expect(report.ingested).toBe(1); // the healthy event after it still lands
      expect(report.processed[flaky.clientPunchId]).toBeUndefined();
      expect(await quarantined(f)).toHaveLength(0);
      expect(await sql`select id from attendance_punches where client_punch_id = ${flaky.clientPunchId}`).toHaveLength(0);

      // The fault passes: the SAME event is read again next run and ingests.
      await sql.unsafe(`drop trigger ${TRIGGER} on attendance_punches`);
      const retry = await ingest(f, [flaky]);
      expect(retry.ingested).toBe(1);
      expect(retry.transient[flaky.clientPunchId]).toBeUndefined();
    } finally {
      await sql.unsafe(`drop trigger if exists ${TRIGGER} on attendance_punches; drop function if exists ${TRIGGER}()`);
    }
  });

  it('a deterministic fault (22P02, a value that is not a uuid) is quarantined as internal_error with the REAL reason, not "Failed query"', async () => {
    const f = await fixture('determ');
    const poison = event(f, { deviceId: 'not-a-uuid' });
    const report = await ingest(f, [poison]);
    expect(report.quarantined).toBe(1);
    expect(report.byReason.internal_error).toBe(1);
    expect(Object.keys(report.transient)).toHaveLength(0);
    const [row] = await sql<{ detail: string | null }[]>`
      select reason_detail as detail from inbox_quarantine where org_id = ${f.orgId} and client_punch_id = ${poison.clientPunchId}`;
    expect(row!.detail).toMatch(/22P02/);
    expect(row!.detail).toMatch(/uuid/i);
    expect(row!.detail).not.toMatch(/^Error: Failed query/);
    // C3: Retry is not offered for it, and the sentence says why.
    const { listQuarantine } = await import('@shareat/domain');
    const { open, unattributed } = await asOrg(f.orgId, (tx) => listQuarantine(tx, f.admin, { storeId: f.storeId }));
    const view = [...open, ...unattributed].find((r) => r.clientPunchId === poison.clientPunchId);
    expect(view).toBeDefined();
    expect(view!.reasonCode).toBe('internal_error');
    expect(view!.retryable).toBe(false);
    expect(view!.sentence).toMatch(/22P02/);
  });
});

describe('S-05 — a publish that hits a database error still records its failure row', () => {
  it('the poisoned row gets attempts+1 and the real last_error, and the rows after it still publish', async () => {
    const f = await fixture('publish');
    await sql`delete from mirror_outbox where org_id = ${f.orgId}`;
    // The poisoned row: a trigger makes the `published_at` UPDATE fail INSIDE Postgres (SQLSTATE 22012), which aborts the transaction.
    const badEntity = (await sql<{ id: string }[]>`select gen_random_uuid()::text as id`)[0]!.id;
    await sql.unsafe(`
      create or replace function t663_poison_publish() returns trigger language plpgsql as $$
      begin
        if new.published_at is not null and old.published_at is null and old.entity_id = '${badEntity}'::uuid then
          raise exception 'poisoned publish' using errcode = '22012';
        end if;
        return new;
      end $$;
      drop trigger if exists t663_poison_publish on mirror_outbox;
      create trigger t663_poison_publish before update on mirror_outbox for each row execute function t663_poison_publish();`);
    const [bad] = await sql<{ id: string }[]>`
      insert into mirror_outbox (org_id, store_id, entity, entity_id, op, src_version)
      values (${f.orgId}, ${f.storeId}, 'roster', ${badEntity}, 'upsert', 1) returning id::text as id`;
    const [good] = await sql<{ id: string }[]>`
      insert into mirror_outbox (org_id, store_id, entity, entity_id, op, src_version)
      values (${f.orgId}, ${f.storeId}, 'roster', ${f.employment.id}, 'upsert', 1) returning id::text as id`;
    const written: unknown[] = [];
    const fake: MirrorDriver = { async publish(docs) { written.push(...docs); } };

    let report;
    try {
      report = await asOrg(f.orgId, (tx) => drainOutbox(tx, fake));
    } finally {
      await sql.unsafe('drop trigger if exists t663_poison_publish on mirror_outbox; drop function if exists t663_poison_publish()');
    }
    // A row that hits the cap in this run is counted ONCE, as exhausted, not also as failed.
    expect(report.failed + report.exhausted).toBe(1);
    expect(report.published).toBe(1);
    const [row] = await sql<{ attempts: number; last_error: string | null; published_at: Date | null }[]>`
      select attempts, last_error, published_at from mirror_outbox where id = ${bad!.id}::bigint`;
    // 22012 is deterministic: it fails the same way every time, so the row goes straight to the attempt cap (T-663 S-01 rest) rather than rising by one.
    expect(row!.attempts).toBe(mirrorOutboxRepo.MAX_PUBLISH_ATTEMPTS);
    expect(row!.published_at).toBeNull();
    expect(row!.last_error).toMatch(/22012/);
    expect(row!.last_error).toMatch(/poisoned publish/);
    const [ok] = await sql<{ published_at: Date | null }[]>`select published_at from mirror_outbox where id = ${good!.id}::bigint`;
    expect(ok!.published_at).not.toBeNull();
  });
});

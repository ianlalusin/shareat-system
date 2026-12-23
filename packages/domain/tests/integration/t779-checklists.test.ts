/**
 * T-779 / WO-15 (migration 0361) - shift checklists real-Postgres integration suite.
 *
 * Covers every refusal and invariant in WO-15 and BOSS ANSWER:
 *   - Authorization: no right, other store, own-report accept refusal
 *   - Submission rules: second report same day (and idempotency on reportId), missing photo when
 *     done=true & needs_photo=true, done=false allowed without photo, manager sees not-done items
 *     first, too late (yesterday past cutoff hour, plus screen business rule override), unknown item
 *   - Template edited after submit leaves submitted report text & needs_photo untouched; templates
 *     and items are retired, never deleted (no DELETE grant to shareat_app)
 *   - Send back (note + >=1 item), send back twice (older note stays in audit_log), resubmit
 *     (only sent-back items may change)
 *   - Accepted report immutability (domain + ENABLE ALWAYS SQL triggers on reports and items,
 *     locking status, who, when, note, and items)
 *   - Photos: upload needs submit_checklist; read works with submit_checklist OR review_checklist
 *     at that store (never another store, never diner, never staff without either); used
 *     checklist_report_items.file_id survives sweepOrphanedFiles while unreferenced photos are swept
 */
import { randomUUID } from 'node:crypto';
import { config } from 'dotenv';
import { sql as dsql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import type { Actor } from '@shareat/auth';
import { addDays, businessDayRange, toBusinessDate } from '@shareat/core/datetime';
import { APP_ROLE, closeDb, DINER_ROLE, transaction, withDinerPrincipal, type Tx } from '@shareat/db';
import {
  acceptChecklist,
  authorizeFileRead,
  canReadFile,
  inMemoryDriver,
  listDueChecklists,
  resubmitChecklist,
  saveChecklistTemplate,
  sendBackChecklist,
  setBusinessRule,
  setStorageDriver,
  submitChecklist,
  sweepOrphanedFiles,
  uploadFile,
} from '@shareat/domain';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

// Minimal valid 1x1 PNG bytes (passes fileBytesMatchType + stripImageMetadata).
const TINY_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

beforeAll(() => {
  setStorageDriver(inMemoryDriver());
});

afterAll(async () => {
  setStorageDriver(null);
  await closeDb();
  await sql.end({ timeout: 5 });
});

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

async function expectRefused(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
    throw new Error('expected refusal, but call succeeded');
  } catch (err) {
    const e = err as Error;
    if (e.message === 'expected refusal, but call succeeded') throw e;
    return e;
  }
}

async function setupWorld() {
  const code = uid('chk');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [stA] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('A')}, 'Lipa') returning id`;
  const [stB] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('B')}, 'Malvar') returning id`;
  const storeA = stA!.id;
  const storeB = stB!.id;

  const mkPerson = async (
    name: string,
    role: 'admin' | 'manager' | 'staff',
    stores: string[],
    grants: string[] = [],
    grantedBy?: string,
  ) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of stores) {
      await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    }
    for (const g of grants) {
      await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source, store_id) values (${p!.id}, ${g}, ${grantedBy ?? p!.id}, 'grant', ${stores[0]!})`;
    }
    return { personId: p!.id, orgId } as Actor;
  };

  const admin = await mkPerson('Admin', 'admin', [storeA, storeB]);
  const managerA1 = await mkPerson('Manager A1', 'manager', [storeA]);
  const managerA2 = await mkPerson('Manager A2', 'manager', [storeA]);
  const managerB = await mkPerson('Manager B', 'manager', [storeB]);
  const staffSubmitA = await mkPerson('Staff Submit A', 'staff', [storeA], ['submit_checklist'], admin.personId);
  const staffReviewOnlyA = await mkPerson('Staff Review Only A', 'staff', [storeA], ['review_checklist'], admin.personId);
  const staffPlainA = await mkPerson('Staff Plain A', 'staff', [storeA]);

  return { orgId, storeA, storeB, admin, managerA1, managerA2, managerB, staffSubmitA, staffReviewOnlyA, staffPlainA };
}

describe('T-779 / WO-15 — shift checklists data, rules, photos, and immutability', () => {
  it('enforces authorization, store scoping, server-authoritative items, photo requirement, date cutoff rule, send-back twice, resubmit restrictions, four-eyes accept, and immutability', async () => {
    const w = await setupWorld();
    const today = toBusinessDate(new Date());
    const yesterday = addDays(today, -1);
    const todayMidnightMs = businessDayRange(today).start.getTime();
    // today 05:55 Manila
    const morning0555 = new Date(todayMidnightMs + 5 * 3600_000 + 55 * 60_000);
    // today 06:05 Manila
    const morning0605 = new Date(todayMidnightMs + 6 * 3600_000 + 5 * 60_000);
    // today 07:30 Manila
    const morning0730 = new Date(todayMidnightMs + 7 * 3600_000 + 30 * 60_000);

    // 1. Template creation refusals: staff without manage_checklists, manager of other store.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        saveChecklistTemplate(tx, w.staffSubmitA, {
          storeId: w.storeA,
          shift: 'opening',
          name: 'Opening prep',
          items: [{ text: 'Check grill temp', needsPhoto: true }],
        }),
      ),
    );
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        saveChecklistTemplate(tx, w.managerB, {
          storeId: w.storeA,
          shift: 'opening',
          name: 'Opening prep',
          items: [{ text: 'Check grill temp', needsPhoto: true }],
        }),
      ),
    );

    // Manager A1 creates opening template with 2 items (1 needs photo, 1 plain).
    const saved = await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(tx, w.managerA1, {
        storeId: w.storeA,
        shift: 'opening',
        name: 'Opening prep',
        items: [
          { text: 'Check grill temp', needsPhoto: true, sortOrder: 1 },
          { text: 'Wipe counter', needsPhoto: false, sortOrder: 2 },
        ],
      }),
    );
    const photoItem = saved.items.find((i) => i.needsPhoto)!;
    const plainItem = saved.items.find((i) => !i.needsPhoto)!;

    // 2. Due list: unauthorized staff & other-store manager refused; staffSubmitA sees it missing.
    await expectRefused(
      asOrg(w.orgId, (tx) => listDueChecklists(tx, w.staffPlainA, { storeId: w.storeA, businessDate: today })),
    );
    await expectRefused(
      asOrg(w.orgId, (tx) => listDueChecklists(tx, w.managerB, { storeId: w.storeA, businessDate: today })),
    );
    const dueBefore = await asOrg(w.orgId, (tx) =>
      listDueChecklists(tx, w.staffSubmitA, { storeId: w.storeA, businessDate: today }),
    );
    expect(dueBefore.missing.map((m) => m.template.id)).toEqual([saved.id]);

    // 3. Submit refusals: no right, other store, unknown item, missing photo when done=true, too late.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(tx, w.staffPlainA, {
          reportId: randomUUID(),
          storeId: w.storeA,
          templateId: saved.id,
          businessDate: today,
          now: morning0605,
          items: [
            { templateItemId: photoItem.id, done: false },
            { templateItemId: plainItem.id, done: true },
          ],
        }),
      ),
    );
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(tx, w.managerB, {
          reportId: randomUUID(),
          storeId: w.storeA,
          templateId: saved.id,
          businessDate: today,
          now: morning0605,
          items: [
            { templateItemId: photoItem.id, done: false },
            { templateItemId: plainItem.id, done: true },
          ],
        }),
      ),
    );
    // Unknown item refused.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(tx, w.staffSubmitA, {
          reportId: randomUUID(),
          storeId: w.storeA,
          templateId: saved.id,
          businessDate: today,
          now: morning0605,
          items: [
            { templateItemId: randomUUID(), done: true },
            { templateItemId: plainItem.id, done: true },
          ],
        }),
      ),
    );
    // Missing photo when done=true & needs_photo=true refused.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(tx, w.staffSubmitA, {
          reportId: randomUUID(),
          storeId: w.storeA,
          templateId: saved.id,
          businessDate: today,
          now: morning0605,
          items: [
            { templateItemId: photoItem.id, done: true, fileId: null },
            { templateItemId: plainItem.id, done: true },
          ],
        }),
      ),
    );
    // Yesterday at 06:05 Manila refused (default cutoff hour is 6).
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(tx, w.staffSubmitA, {
          reportId: randomUUID(),
          storeId: w.storeA,
          templateId: saved.id,
          businessDate: yesterday,
          now: morning0605,
          items: [
            { templateItemId: photoItem.id, done: false },
            { templateItemId: plainItem.id, done: true },
          ],
        }),
      ),
    );

    // 4. Submit with done=false on the photo item succeeds without a photo, and not-done items come FIRST.
    const reportId = randomUUID();
    const submitted = await asOrg(w.orgId, (tx) =>
      submitChecklist(tx, w.staffSubmitA, {
        reportId,
        storeId: w.storeA,
        templateId: saved.id,
        businessDate: today,
        now: morning0605,
        items: [
          { templateItemId: photoItem.id, done: false },
          { templateItemId: plainItem.id, done: true },
        ],
      }),
    );
    expect(submitted.report.status).toBe('submitted');
    // Not-done item appears FIRST for the manager.
    expect(submitted.items[0]!.done).toBe(false);
    expect(submitted.items[0]!.text).toBe('Check grill temp');
    expect(submitted.items[1]!.done).toBe(true);

    // Idempotent on the same reportId.
    const replay = await asOrg(w.orgId, (tx) =>
      submitChecklist(tx, w.staffSubmitA, {
        reportId,
        storeId: w.storeA,
        templateId: saved.id,
        businessDate: today,
        now: morning0605,
        items: [
          { templateItemId: photoItem.id, done: false },
          { templateItemId: plainItem.id, done: true },
        ],
      }),
    );
    expect(replay.report.id).toBe(reportId);

    // Second report for the same template & date with a DIFFERENT reportId refused.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(tx, w.staffSubmitA, {
          reportId: randomUUID(),
          storeId: w.storeA,
          templateId: saved.id,
          businessDate: today,
          now: morning0605,
          items: [
            { templateItemId: photoItem.id, done: false },
            { templateItemId: plainItem.id, done: true },
          ],
        }),
      ),
    );

    // 5. Template edited after submit leaves the submitted report alone; omitted item is retired, never deleted.
    await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(tx, w.managerA1, {
        id: saved.id,
        storeId: w.storeA,
        shift: 'opening',
        name: 'Opening prep v2',
        items: [{ id: photoItem.id, text: 'NEW WORDING', needsPhoto: false, sortOrder: 1 }],
      }),
    );
    const afterTemplateEdit = await asOrg(w.orgId, (tx) =>
      listDueChecklists(tx, w.managerA1, { storeId: w.storeA, businessDate: today }),
    );
    const liveReport = afterTemplateEdit.submitted.find((r) => r.report.id === reportId)!;
    expect(liveReport.items.find((i) => i.templateItemId === photoItem.id)?.text).toBe('Check grill temp');
    expect(liveReport.items.find((i) => i.templateItemId === photoItem.id)?.needsPhoto).toBe(true);

    // 6. Send back: note + >=1 item required; staff without review_checklist refused; send back twice logs both notes.
    const reportPhotoItem = submitted.items.find((i) => i.templateItemId === photoItem.id)!;
    const reportPlainItem = submitted.items.find((i) => i.templateItemId === plainItem.id)!;

    await expectRefused(
      asOrg(w.orgId, (tx) =>
        sendBackChecklist(tx, w.staffSubmitA, { reportId, storeId: w.storeA, note: 'Fix grill', itemIds: [reportPhotoItem.id] }),
      ),
    );
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        sendBackChecklist(tx, w.managerA1, { reportId, storeId: w.storeA, note: '   ', itemIds: [reportPhotoItem.id] }),
      ),
    );
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        sendBackChecklist(tx, w.managerA1, { reportId, storeId: w.storeA, note: 'Fix', itemIds: [] }),
      ),
    );

    const sb1 = await asOrg(w.orgId, (tx) =>
      sendBackChecklist(tx, w.managerA1, {
        reportId,
        storeId: w.storeA,
        note: 'First note: take grill photo',
        itemIds: [reportPhotoItem.id],
      }),
    );
    expect(sb1.report.status).toBe('sent_back');

    // Resubmit trying to change an item that was NOT sent back is refused.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        resubmitChecklist(tx, w.staffSubmitA, {
          reportId,
          storeId: w.storeA,
          items: [
            { itemId: reportPhotoItem.id, done: false },
            { itemId: reportPlainItem.id, done: false },
          ],
        }),
      ),
    );

    // Upload a checklist_photo as staffSubmitA (review-only staff cannot upload).
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        uploadFile(tx, w.staffReviewOnlyA, {
          purpose: 'checklist_photo',
          storeId: w.storeA,
          contentType: 'image/png',
          bytes: TINY_PNG,
        }),
      ),
    );
    const uploaded = await asOrg(w.orgId, (tx) =>
      uploadFile(tx, w.staffSubmitA, {
        purpose: 'checklist_photo',
        storeId: w.storeA,
        contentType: 'image/png',
        bytes: TINY_PNG,
      }),
    );

    // Resubmit sent-back item as done=true with photo succeeds.
    const resub1 = await asOrg(w.orgId, (tx) =>
      resubmitChecklist(tx, w.staffSubmitA, {
        reportId,
        storeId: w.storeA,
        items: [{ itemId: reportPhotoItem.id, done: true, fileId: uploaded.fileId }],
      }),
    );
    expect(resub1.report.status).toBe('submitted');

    // Send back a SECOND time; older note stays in audit_log.
    await asOrg(w.orgId, (tx) =>
      sendBackChecklist(tx, w.managerA1, {
        reportId,
        storeId: w.storeA,
        note: 'Second note: photo blurry',
        itemIds: [reportPhotoItem.id],
      }),
    );
    const auditNotes = await sql<{ note: string }[]>`
      select after->>'managerNote' as note from audit_log
       where org_id = ${w.orgId} and entity_id = ${reportId} and action = 'checklist.sent_back'
       order by recorded_at asc, id asc`;
    expect(auditNotes.map((r) => r.note)).toEqual([
      'First note: take grill photo',
      'Second note: photo blurry',
    ]);

    // Resubmit keeping the existing photo.
    await asOrg(w.orgId, (tx) =>
      resubmitChecklist(tx, w.staffSubmitA, {
        reportId,
        storeId: w.storeA,
        items: [{ itemId: reportPhotoItem.id, done: true }],
      }),
    );

    // 7. Photo reading: submit_checklist OR review_checklist at store A allowed; manager B, plain staff, and diner refused.
    expect(await asOrg(w.orgId, (tx) => canReadFile(tx, w.staffSubmitA, uploaded.fileId))).toBe(true);
    expect(await asOrg(w.orgId, (tx) => canReadFile(tx, w.staffReviewOnlyA, uploaded.fileId))).toBe(true);
    expect(await asOrg(w.orgId, (tx) => canReadFile(tx, w.managerB, uploaded.fileId))).toBe(false);
    expect(await asOrg(w.orgId, (tx) => canReadFile(tx, w.staffPlainA, uploaded.fileId))).toBe(false);
    await asOrg(w.orgId, (tx) => authorizeFileRead(tx, w.staffReviewOnlyA, { fileId: uploaded.fileId }));
    await expectRefused(asOrg(w.orgId, (tx) => authorizeFileRead(tx, w.managerB, { fileId: uploaded.fileId })));
    await expectRefused(
      withDinerPrincipal(w.orgId, (tx) => tx.execute(dsql`select id from stored_files where id = ${uploaded.fileId}`)),
    );
    const dinerChecklistGrants = await sql`
      select 1 from information_schema.table_privileges
       where grantee = ${DINER_ROLE} and table_name in ('checklist_templates','checklist_template_items','checklist_reports','checklist_report_items')`;
    expect(dinerChecklistGrants).toHaveLength(0);

    // 8. Orphan sweep protects checklist_report_items.file_id even if linked_to were null, while sweeping unreferenced old photos.
    const orphanUpload = await asOrg(w.orgId, (tx) =>
      uploadFile(tx, w.staffSubmitA, {
        purpose: 'checklist_photo',
        storeId: w.storeA,
        contentType: 'image/png',
        bytes: TINY_PNG,
      }),
    );
    await sql`update stored_files set uploaded_at = now() - interval '48 hours' where id in (${uploaded.fileId}, ${orphanUpload.fileId})`;
    await sql`update stored_files set linked_to = null where id = ${uploaded.fileId}`;
    const swept = await sweepOrphanedFiles(w.orgId, 24);
    expect(swept.removed).toBeGreaterThanOrEqual(1);
    const surviving = await sql<{ id: string }[]>`select id from stored_files where id in (${uploaded.fileId}, ${orphanUpload.fileId})`;
    expect(surviving.map((r) => r.id)).toEqual([uploaded.fileId]);

    // 9. Accept: managerA1 accepts staffSubmitA's report; own-report accept refused; accepted report is immutable.
    // Submit a second template as managerA1 to prove own-report accept refusal.
    const tpl2 = await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(tx, w.managerA1, {
        storeId: w.storeA,
        shift: 'closing',
        name: 'Closing lockup',
        items: [{ text: 'Lock back door', needsPhoto: false }],
      }),
    );
    const ownReportId = randomUUID();
    await asOrg(w.orgId, (tx) =>
      submitChecklist(tx, w.managerA1, {
        reportId: ownReportId,
        storeId: w.storeA,
        templateId: tpl2.id,
        businessDate: yesterday,
        now: morning0555,
        items: [{ templateItemId: tpl2.items[0]!.id, done: true }],
      }),
    );
    await expectRefused(
      asOrg(w.orgId, (tx) => acceptChecklist(tx, w.managerA1, { reportId: ownReportId, storeId: w.storeA })),
    );
    // Raising checklists.yesterday_cutoff_hour to 8 allows yesterday at 07:30 Manila for a third template.
    await asOrg(w.orgId, (tx) =>
      setBusinessRule(tx, w.admin, {
        key: 'checklists.yesterday_cutoff_hour',
        value: '8',
        effectiveFrom: today,
        reason: 'Allow late night crew until 08:00',
      }),
    );
    const tpl3 = await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(tx, w.managerA1, {
        storeId: w.storeA,
        shift: 'mid',
        name: 'Mid shift',
        items: [{ text: 'Restock napkins', needsPhoto: false }],
      }),
    );
    const lateOk = await asOrg(w.orgId, (tx) =>
      submitChecklist(tx, w.staffSubmitA, {
        reportId: randomUUID(),
        storeId: w.storeA,
        templateId: tpl3.id,
        businessDate: yesterday,
        now: morning0730,
        items: [{ templateItemId: tpl3.items[0]!.id, done: true }],
      }),
    );
    expect(lateOk.report.businessDate).toBe(yesterday);

    // Manager A2 accepts managerA1's report; then both domain and raw SQL edits/deletes are refused.
    const accepted = await asOrg(w.orgId, (tx) =>
      acceptChecklist(tx, w.managerA2, { reportId: ownReportId, storeId: w.storeA }),
    );
    expect(accepted.report.status).toBe('accepted');
    expect(accepted.report.decidedBy).toBe(w.managerA2.personId);

    await expectRefused(
      asOrg(w.orgId, (tx) =>
        sendBackChecklist(tx, w.managerA2, {
          reportId: ownReportId,
          storeId: w.storeA,
          note: 'Try editing accepted',
          itemIds: [accepted.items[0]!.id],
        }),
      ),
    );
    await expectRefused(sql`update checklist_reports set manager_note = 'tampered' where id = ${ownReportId}`);
    await expectRefused(sql`update checklist_reports set decided_by = ${w.admin.personId} where id = ${ownReportId}`);
    await expectRefused(sql`update checklist_report_items set done = false where report_id = ${ownReportId}`);
    await expectRefused(sql`delete from checklist_reports where id = ${ownReportId}`);
    await expectRefused(sql`delete from checklist_report_items where report_id = ${ownReportId}`);

    // shareat_app has no DELETE grant on any of the four checklist tables.
    const appDelGrants = await sql`
      select table_name from information_schema.table_privileges
       where grantee = ${APP_ROLE} and privilege_type = 'DELETE'
         and table_name in ('checklist_templates','checklist_template_items','checklist_reports','checklist_report_items')`;
    expect(appDelGrants).toHaveLength(0);
  });
});

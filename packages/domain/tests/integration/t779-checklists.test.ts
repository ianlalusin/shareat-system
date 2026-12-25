/**
 * T-779 / WO-15 (migration 0361) - shift checklists real-Postgres integration suite.
 *
 * Covers every refusal and invariant in WO-15, BOSS ANSWER, and BOSS FIX:
 *   - Authorization: no right, other store, store B with store A's template/report/item ids
 *   - Position checks: position-bound template submitted only by holder at that store or reviewer;
 *     staff see own + "anyone" lists as due; reviewers see all
 *   - Template edits: changing text or needs_photo retires old item and adds a new one so stale
 *     forms are refused; past-day due lists honour created_at..retired_at (Manila calendar days);
 *     submitted report wording & needs_photo stay frozen; no DELETE grant to shareat_app
 *   - Submission rules: unknown item asserts plain sentence; missing photo when done=true &
 *     needs_photo=true; done=false allowed without photo; manager sees not-done items first;
 *     photo of another person / another purpose / another store refused; yesterday past cutoff
 *     refused (and rule override allows it)
 *   - Idempotent replays: submit (also after midnight), send back, resubmit, and accept by the
 *     same person return the first result
 *   - Own work: second person (including a manager) may finish a sent-back report; `answered_by`
 *     tracks item answerers; accepting a report you submitted OR answered any item on is refused
 *     in domain AND by DB trigger; DB trigger also refuses INSERT of an already-accepted report
 *   - Photos: upload needs submit_checklist; read works with submit_checklist OR review_checklist
 *     at that store (never another store, never diner, never plain staff); replaced photo stays
 *     linked until accept and is released on accept; used file_id survives sweepOrphanedFiles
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

async function expectRefused(p: Promise<unknown>): Promise<Error & { userMessage?: string }> {
  try {
    await p;
    throw new Error('expected refusal, but call succeeded');
  } catch (err) {
    const e = err as Error & { userMessage?: string };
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

  const [posCashier] = await sql<{ id: string }[]>`
    insert into positions (org_id, store_id, name, is_canonical, is_active)
    values (${orgId}, null, 'Cashier', true, true) returning id`;
  const [posKitchen] = await sql<{ id: string }[]>`
    insert into positions (org_id, store_id, name, is_canonical, is_active)
    values (${orgId}, null, 'Kitchen Staff', true, true) returning id`;

  const mkPerson = async (
    name: string,
    role: 'admin' | 'manager' | 'staff',
    stores: string[],
    grants: string[] = [],
    grantedBy?: string,
    positionAtStore?: { storeId: string; positionId: string },
  ) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of stores) {
      await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    }
    for (const g of grants) {
      await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source, store_id) values (${p!.id}, ${g}, ${grantedBy ?? p!.id}, 'grant', ${stores[0]!})`;
    }
    if (positionAtStore) {
      const [emp] = await sql<{ id: string }[]>`
        insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on)
        values (${orgId}, ${positionAtStore.storeId}, ${p!.id}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, 'regular', '2025-01-01')
        returning id`;
      await sql`insert into employment_positions (employment_id, position_id, is_primary) values (${emp!.id}, ${positionAtStore.positionId}, true)`;
    }
    return { personId: p!.id, orgId } as Actor;
  };

  const admin = await mkPerson('Admin', 'admin', [storeA, storeB]);
  const managerA1 = await mkPerson('Manager A1', 'manager', [storeA]);
  const managerA2 = await mkPerson('Manager A2', 'manager', [storeA]);
  const managerB = await mkPerson('Manager B', 'manager', [storeB]);
  const staffCashierA = await mkPerson(
    'Cashier A',
    'staff',
    [storeA],
    ['submit_checklist', 'record_supplier_invoice'],
    admin.personId,
    { storeId: storeA, positionId: posCashier!.id },
  );
  const staffKitchenA = await mkPerson(
    'Kitchen A',
    'staff',
    [storeA],
    ['submit_checklist'],
    admin.personId,
    { storeId: storeA, positionId: posKitchen!.id },
  );
  const staffReviewOnlyA = await mkPerson('Staff Review Only A', 'staff', [storeA], ['review_checklist'], admin.personId);
  const staffPlainA = await mkPerson('Staff Plain A', 'staff', [storeA]);

  return {
    orgId,
    storeA,
    storeB,
    posCashierId: posCashier!.id,
    posKitchenId: posKitchen!.id,
    admin,
    managerA1,
    managerA2,
    managerB,
    staffSubmitA: staffCashierA,
    staffKitchenA,
    staffReviewOnlyA,
    staffPlainA,
  };
}

describe('T-779 / WO-15 — shift checklists data, rules, photos, and immutability', () => {
  it('enforces authorization, positions, store isolation, item-edit retirement, past-day lifecycle, photo ownership/release, idempotency, own-work block, and DB guards', async () => {
    const w = await setupWorld();
    const today = toBusinessDate(new Date());
    const yesterday = addDays(today, -1);
    const twoDaysAgo = addDays(today, -2);
    const tomorrow = addDays(today, 1);
    const todayMidnightMs = businessDayRange(today).start.getTime();
    const yesterdayNoon = new Date(businessDayRange(yesterday).start.getTime() + 12 * 3600_000);
    // today 05:55 Manila
    const morning0555 = new Date(todayMidnightMs + 5 * 3600_000 + 55 * 60_000);
    // today 06:05 Manila
    const morning0605 = new Date(todayMidnightMs + 6 * 3600_000 + 5 * 60_000);
    // today 07:30 Manila
    const morning0730 = new Date(todayMidnightMs + 7 * 3600_000 + 30 * 60_000);
    // tomorrow 00:05 Manila (after midnight!)
    const afterMidnight = new Date(businessDayRange(tomorrow).start.getTime() + 5 * 60_000);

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

    // Manager A1 creates an "anyone" opening template (created yesterday so it counts for yesterday & today, not twoDaysAgo)
    // AND a Cashier-only mid template.
    const saved = await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(
        tx,
        w.managerA1,
        {
          storeId: w.storeA,
          shift: 'opening',
          name: 'Opening prep',
          items: [
            { text: 'Check grill temp', needsPhoto: true, sortOrder: 1 },
            { text: 'Wipe counter', needsPhoto: false, sortOrder: 2 },
          ],
        },
        { now: yesterdayNoon },
      ),
    );
    const cashierTpl = await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(
        tx,
        w.managerA1,
        {
          storeId: w.storeA,
          shift: 'mid',
          positionId: w.posCashierId,
          name: 'Cashier mid-shift',
          items: [{ text: 'Count petty cash', needsPhoto: false, sortOrder: 1 }],
        },
        { now: yesterdayNoon },
      ),
    );
    const photoItem = saved.items.find((i) => i.needsPhoto)!;
    const plainItem = saved.items.find((i) => !i.needsPhoto)!;

    // 2. Past-day lifecycle & position filtering in listDueChecklists.
    // Two days ago (before template existed): nothing due.
    const dueTwoDaysAgo = await asOrg(w.orgId, (tx) =>
      listDueChecklists(tx, w.managerA1, { storeId: w.storeA, businessDate: twoDaysAgo }, { now: morning0605 }),
    );
    expect(dueTwoDaysAgo.due).toHaveLength(0);

    // Kitchen staff sees ONLY the "anyone" template, NOT the Cashier-only template.
    const dueKitchen = await asOrg(w.orgId, (tx) =>
      listDueChecklists(tx, w.staffKitchenA, { storeId: w.storeA, businessDate: today }, { now: morning0605 }),
    );
    expect(dueKitchen.due.map((d) => d.template.id)).toEqual([saved.id]);

    // Cashier sees BOTH; reviewer sees BOTH.
    const dueCashier = await asOrg(w.orgId, (tx) =>
      listDueChecklists(tx, w.staffSubmitA, { storeId: w.storeA, businessDate: today }, { now: morning0605 }),
    );
    expect(dueCashier.due.map((d) => d.template.id).sort()).toEqual([saved.id, cashierTpl.id].sort());

    const dueReviewer = await asOrg(w.orgId, (tx) =>
      listDueChecklists(tx, w.staffReviewOnlyA, { storeId: w.storeA, businessDate: today }, { now: morning0605 }),
    );
    expect(dueReviewer.due.map((d) => d.template.id).sort()).toEqual([saved.id, cashierTpl.id].sort());

    // Kitchen staff cannot submit the Cashier-only template; reviewer (managerA1) can.
    const wrongPosErr = await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(
          tx,
          w.staffKitchenA,
          {
            reportId: randomUUID(),
            storeId: w.storeA,
            templateId: cashierTpl.id,
            businessDate: today,
            items: [{ templateItemId: cashierTpl.items[0]!.id, done: true }],
          },
          { now: morning0605 },
        ),
      ),
    );
    expect(wrongPosErr.userMessage).toMatch(/different position/i);

    // 3. Cross-store refusals: store B with store A's template id.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        saveChecklistTemplate(tx, w.managerB, {
          id: saved.id,
          storeId: w.storeB,
          shift: 'opening',
          name: 'Hijack',
          items: [{ text: 'Nope', needsPhoto: false }],
        }),
      ),
    );
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(
          tx,
          w.managerB,
          {
            reportId: randomUUID(),
            storeId: w.storeB,
            templateId: saved.id,
            businessDate: today,
            items: [
              { templateItemId: photoItem.id, done: false },
              { templateItemId: plainItem.id, done: true },
            ],
          },
          { now: morning0605 },
        ),
      ),
    );

    // Unknown item asserts the plain sentence.
    const unknownItemErr = await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(
          tx,
          w.staffSubmitA,
          {
            reportId: randomUUID(),
            storeId: w.storeA,
            templateId: saved.id,
            businessDate: today,
            items: [
              { templateItemId: randomUUID(), done: true },
              { templateItemId: plainItem.id, done: true },
            ],
          },
          { now: morning0605 },
        ),
      ),
    );
    expect(unknownItemErr.userMessage).toMatch(/does not belong to this template/i);

    // Photo of another person, another purpose, and another store are each refused on submit.
    const otherPersonPhoto = await asOrg(w.orgId, (tx) =>
      uploadFile(tx, w.staffKitchenA, { purpose: 'checklist_photo', storeId: w.storeA, contentType: 'image/png', bytes: TINY_PNG }),
    );
    const otherPurposePhoto = await asOrg(w.orgId, (tx) =>
      uploadFile(tx, w.staffSubmitA, { purpose: 'receipt_photo', storeId: w.storeA, contentType: 'image/png', bytes: TINY_PNG }),
    );
    const otherStorePhoto = await asOrg(w.orgId, (tx) =>
      uploadFile(tx, w.managerB, { purpose: 'checklist_photo', storeId: w.storeB, contentType: 'image/png', bytes: TINY_PNG }),
    );
    for (const badFileId of [otherPersonPhoto.fileId, otherPurposePhoto.fileId, otherStorePhoto.fileId]) {
      const err = await expectRefused(
        asOrg(w.orgId, (tx) =>
          submitChecklist(
            tx,
            w.staffSubmitA,
            {
              reportId: randomUUID(),
              storeId: w.storeA,
              templateId: saved.id,
              businessDate: today,
              items: [
                { templateItemId: photoItem.id, done: true, fileId: badFileId },
                { templateItemId: plainItem.id, done: true },
              ],
            },
            { now: morning0605 },
          ),
        ),
      );
      expect(err.userMessage).toMatch(/no longer available/i);
    }

    // Missing photo when done=true & needs_photo=true refused; yesterday at 06:05 refused.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(
          tx,
          w.staffSubmitA,
          {
            reportId: randomUUID(),
            storeId: w.storeA,
            templateId: saved.id,
            businessDate: today,
            items: [
              { templateItemId: photoItem.id, done: true, fileId: null },
              { templateItemId: plainItem.id, done: true },
            ],
          },
          { now: morning0605 },
        ),
      ),
    );
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(
          tx,
          w.staffSubmitA,
          {
            reportId: randomUUID(),
            storeId: w.storeA,
            templateId: saved.id,
            businessDate: yesterday,
            items: [
              { templateItemId: photoItem.id, done: false },
              { templateItemId: plainItem.id, done: true },
            ],
          },
          { now: morning0605 },
        ),
      ),
    );

    // 4. Submit with done=false on photoItem succeeds, not-done comes FIRST, and replay AFTER MIDNIGHT is idempotent.
    const reportId = randomUUID();
    const submitted = await asOrg(w.orgId, (tx) =>
      submitChecklist(
        tx,
        w.staffSubmitA,
        {
          reportId,
          storeId: w.storeA,
          templateId: saved.id,
          items: [
            { templateItemId: photoItem.id, done: false },
            { templateItemId: plainItem.id, done: true },
          ],
        },
        { now: morning0605 },
      ),
    );
    expect(submitted.report.status).toBe('submitted');
    expect(submitted.items[0]!.done).toBe(false);
    expect(submitted.items[0]!.answeredBy).toBe(w.staffSubmitA.personId);
    expect(submitted.items[1]!.done).toBe(true);

    // Replay of submitChecklist with omitted businessDate AFTER MIDNIGHT returns the first result.
    const replayAfterMidnight = await asOrg(w.orgId, (tx) =>
      submitChecklist(
        tx,
        w.staffSubmitA,
        {
          reportId,
          storeId: w.storeA,
          templateId: saved.id,
          items: [
            { templateItemId: photoItem.id, done: false },
            { templateItemId: plainItem.id, done: true },
          ],
        },
        { now: afterMidnight },
      ),
    );
    expect(replayAfterMidnight.report.id).toBe(reportId);
    expect(replayAfterMidnight.report.businessDate).toBe(today);

    // Second report for same template & date with different reportId refused.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(
          tx,
          w.staffSubmitA,
          {
            reportId: randomUUID(),
            storeId: w.storeA,
            templateId: saved.id,
            businessDate: today,
            items: [
              { templateItemId: photoItem.id, done: false },
              { templateItemId: plainItem.id, done: true },
            ],
          },
          { now: morning0605 },
        ),
      ),
    );

    // 5. Editing item wording retires old item id and creates a new one; stale form with old item id is refused;
    //    existing submitted report keeps original wording & needs_photo.
    const edited = await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(tx, w.managerA1, {
        id: saved.id,
        storeId: w.storeA,
        shift: 'opening',
        name: 'Opening prep v2',
        items: [{ id: photoItem.id, text: 'NEW WORDING', needsPhoto: false, sortOrder: 1 }],
      }),
    );
    const oldRowAfter = edited.items.find((i) => i.id === photoItem.id)!;
    const newRowAfter = edited.items.find((i) => i.isActive && i.text === 'NEW WORDING')!;
    expect(oldRowAfter.isActive).toBe(false);
    expect(oldRowAfter.text).toBe('Check grill temp');
    expect(newRowAfter.id).not.toBe(photoItem.id);

    // Stale form submitting old retired photoItem.id is refused.
    const staleErr = await expectRefused(
      asOrg(w.orgId, (tx) =>
        submitChecklist(
          tx,
          w.staffSubmitA,
          {
            reportId: randomUUID(),
            storeId: w.storeA,
            templateId: saved.id,
            businessDate: tomorrow,
            items: [{ templateItemId: photoItem.id, done: true }],
          },
          { now: afterMidnight },
        ),
      ),
    );
    expect(staleErr.userMessage).toMatch(/does not belong to this template/i);

    const afterTemplateEdit = await asOrg(w.orgId, (tx) =>
      listDueChecklists(tx, w.managerA1, { storeId: w.storeA, businessDate: today }, { now: morning0605 }),
    );
    const liveReport = afterTemplateEdit.submitted.find((r) => r.report.id === reportId)!;
    expect(liveReport.items.find((i) => i.templateItemId === photoItem.id)?.text).toBe('Check grill temp');
    expect(liveReport.items.find((i) => i.templateItemId === photoItem.id)?.needsPhoto).toBe(true);

    // 6. Send back: store B with store A's report/item ids refused; replay idempotent; second send-back logs both notes.
    const reportPhotoItem = submitted.items.find((i) => i.templateItemId === photoItem.id)!;
    const reportPlainItem = submitted.items.find((i) => i.templateItemId === plainItem.id)!;

    await expectRefused(
      asOrg(w.orgId, (tx) =>
        sendBackChecklist(tx, w.managerB, { reportId, storeId: w.storeB, note: 'Cross store', itemIds: [reportPhotoItem.id] }),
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

    // Idempotent replay of sendBackChecklist by same person returns first result without duplicating audit log.
    const sb1Replay = await asOrg(w.orgId, (tx) =>
      sendBackChecklist(tx, w.managerA1, {
        reportId,
        storeId: w.storeA,
        note: 'First note: take grill photo',
        itemIds: [reportPhotoItem.id],
      }),
    );
    expect(sb1Replay.report.status).toBe('sent_back');

    // Cross-store resubmit & accept refused.
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        resubmitChecklist(tx, w.managerB, { reportId, storeId: w.storeB, items: [{ itemId: reportPhotoItem.id, done: false }] }),
      ),
    );

    // Resubmit trying to change an item not sent back is refused.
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

    // Upload first photo (staffReviewOnlyA cannot upload; staffSubmitA can).
    await expectRefused(
      asOrg(w.orgId, (tx) =>
        uploadFile(tx, w.staffReviewOnlyA, { purpose: 'checklist_photo', storeId: w.storeA, contentType: 'image/png', bytes: TINY_PNG }),
      ),
    );
    const photo1 = await asOrg(w.orgId, (tx) =>
      uploadFile(tx, w.staffSubmitA, { purpose: 'checklist_photo', storeId: w.storeA, contentType: 'image/png', bytes: TINY_PNG }),
    );
    const resub1 = await asOrg(w.orgId, (tx) =>
      resubmitChecklist(tx, w.staffSubmitA, {
        reportId,
        storeId: w.storeA,
        items: [{ itemId: reportPhotoItem.id, done: true, fileId: photo1.fileId }],
      }),
    );
    expect(resub1.report.status).toBe('submitted');

    // Idempotent replay of resubmitChecklist by same person returns first result.
    const resub1Replay = await asOrg(w.orgId, (tx) =>
      resubmitChecklist(tx, w.staffSubmitA, {
        reportId,
        storeId: w.storeA,
        items: [{ itemId: reportPhotoItem.id, done: true, fileId: photo1.fileId }],
      }),
    );
    expect(resub1Replay.report.status).toBe('submitted');

    // Send back a SECOND time; older note stays in audit_log (2 rows, not 3 from replay).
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

    // A SECOND PERSON (managerA2!) finishes the sent-back report with a REPLACEMENT photo (photo2).
    // photo1 must STAY LINKED until acceptance, AND managerA2 must now be blocked from accepting!
    const photo2 = await asOrg(w.orgId, (tx) =>
      uploadFile(tx, w.managerA2, { purpose: 'checklist_photo', storeId: w.storeA, contentType: 'image/png', bytes: TINY_PNG }),
    );
    await asOrg(w.orgId, (tx) =>
      resubmitChecklist(tx, w.managerA2, {
        reportId,
        storeId: w.storeA,
        items: [{ itemId: reportPhotoItem.id, done: true, fileId: photo2.fileId }],
      }),
    );

    // Replaced photo1 is STILL linked before accept!
    const [p1BeforeAccept] = await sql<{ linked_to: string | null }[]>`select linked_to from stored_files where id = ${photo1.fileId}`;
    expect(p1BeforeAccept!.linked_to).toBe(reportPhotoItem.id);

    // Manager A2 who redid the sent-back report CANNOT accept it — both domain AND raw DB trigger refuse!
    const managerRedidErr = await expectRefused(
      asOrg(w.orgId, (tx) => acceptChecklist(tx, w.managerA2, { reportId, storeId: w.storeA })),
    );
    expect(managerRedidErr.userMessage).toMatch(/submitted or filled in yourself/i);
    await expectRefused(
      sql`update checklist_reports set status = 'accepted', decided_by = ${w.managerA2.personId}, decided_at = now() where id = ${reportId}`,
    );

    // 7. Photo reading: submit_checklist OR review_checklist at store A allowed; manager B, plain staff, and diner refused.
    expect(await asOrg(w.orgId, (tx) => canReadFile(tx, w.staffSubmitA, photo2.fileId))).toBe(true);
    expect(await asOrg(w.orgId, (tx) => canReadFile(tx, w.staffReviewOnlyA, photo2.fileId))).toBe(true);
    expect(await asOrg(w.orgId, (tx) => canReadFile(tx, w.managerB, photo2.fileId))).toBe(false);
    expect(await asOrg(w.orgId, (tx) => canReadFile(tx, w.staffPlainA, photo2.fileId))).toBe(false);
    await asOrg(w.orgId, (tx) => authorizeFileRead(tx, w.staffReviewOnlyA, { fileId: photo2.fileId }));
    await expectRefused(asOrg(w.orgId, (tx) => authorizeFileRead(tx, w.managerB, { fileId: photo2.fileId })));
    await expectRefused(
      withDinerPrincipal(w.orgId, (tx) => tx.execute(dsql`select id from stored_files where id = ${photo2.fileId}`)),
    );
    const dinerChecklistGrants = await sql`
      select 1 from information_schema.table_privileges
       where grantee = ${DINER_ROLE} and table_name in ('checklist_templates','checklist_template_items','checklist_reports','checklist_report_items')`;
    expect(dinerChecklistGrants).toHaveLength(0);

    // Manager A1 accepts reportId -> photo1 is NOW released (linked_to = null), replay by managerA1 is idempotent!
    const acc1 = await asOrg(w.orgId, (tx) => acceptChecklist(tx, w.managerA1, { reportId, storeId: w.storeA }));
    expect(acc1.report.status).toBe('accepted');
    const [p1AfterAccept] = await sql<{ linked_to: string | null }[]>`select linked_to from stored_files where id = ${photo1.fileId}`;
    expect(p1AfterAccept!.linked_to).toBeNull();

    const acc1Replay = await asOrg(w.orgId, (tx) => acceptChecklist(tx, w.managerA1, { reportId, storeId: w.storeA }));
    expect(acc1Replay.report.status).toBe('accepted');
    // Different reviewer calling accept on already-accepted report is refused; cross-store accept refused.
    await expectRefused(asOrg(w.orgId, (tx) => acceptChecklist(tx, w.admin, { reportId, storeId: w.storeA })));
    await expectRefused(asOrg(w.orgId, (tx) => acceptChecklist(tx, w.managerB, { reportId, storeId: w.storeB })));

    // 8. Orphan sweep protects checklist_report_items.file_id (photo2) even if linked_to were null, while sweeping released/orphan photos.
    const orphanUpload = await asOrg(w.orgId, (tx) =>
      uploadFile(tx, w.staffSubmitA, { purpose: 'checklist_photo', storeId: w.storeA, contentType: 'image/png', bytes: TINY_PNG }),
    );
    await sql`update stored_files set uploaded_at = now() - interval '48 hours' where id in (${photo2.fileId}, ${orphanUpload.fileId})`;
    await sql`update stored_files set linked_to = null where id = ${photo2.fileId}`;
    const swept = await sweepOrphanedFiles(w.orgId, 24);
    expect(swept.removed).toBeGreaterThanOrEqual(1);
    const surviving = await sql<{ id: string }[]>`select id from stored_files where id in (${photo2.fileId}, ${orphanUpload.fileId})`;
    expect(surviving.map((r) => r.id)).toEqual([photo2.fileId]);

    // 9. Database refuses INSERT of an already-accepted report AND refuses mutating/deleting an accepted report or its items.
    await expectRefused(
      sql`insert into checklist_reports (id, org_id, store_id, template_id, business_date, status, submitted_by, decided_by, decided_at)
          values (${randomUUID()}, ${w.orgId}, ${w.storeA}, ${cashierTpl.id}, ${yesterday}, 'accepted', ${w.staffSubmitA.personId}, ${w.managerA1.personId}, now())`,
    );
    await expectRefused(sql`update checklist_reports set manager_note = 'tampered' where id = ${reportId}`);
    await expectRefused(sql`update checklist_reports set decided_by = ${w.admin.personId} where id = ${reportId}`);
    await expectRefused(sql`update checklist_report_items set done = false where report_id = ${reportId}`);
    await expectRefused(sql`delete from checklist_reports where id = ${reportId}`);
    await expectRefused(sql`delete from checklist_report_items where report_id = ${reportId}`);

    // 10. Raising checklists.yesterday_cutoff_hour to 8 allows yesterday at 07:30 Manila; retiring template sets retired_at
    //     so tomorrow no longer lists it.
    await asOrg(w.orgId, (tx) =>
      setBusinessRule(tx, w.admin, {
        key: 'checklists.yesterday_cutoff_hour',
        value: '8',
        effectiveFrom: today,
        reason: 'Allow late night crew until 08:00',
      }),
    );
    const lateOk = await asOrg(w.orgId, (tx) =>
      submitChecklist(
        tx,
        w.managerA1,
        {
          reportId: randomUUID(),
          storeId: w.storeA,
          templateId: cashierTpl.id,
          businessDate: yesterday,
          items: [{ templateItemId: cashierTpl.items[0]!.id, done: true }],
        },
        { now: morning0730 },
      ),
    );
    expect(lateOk.report.businessDate).toBe(yesterday);

    // Retiring cashierTpl today: not due tomorrow.
    await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(
        tx,
        w.managerA1,
        {
          id: cashierTpl.id,
          storeId: w.storeA,
          shift: 'mid',
          positionId: w.posCashierId,
          name: 'Cashier mid-shift',
          isActive: false,
          items: [{ id: cashierTpl.items[0]!.id, text: 'Count petty cash', needsPhoto: false, isActive: true }],
        },
        { now: morning0730 },
      ),
    );
    const dueTomorrow = await asOrg(w.orgId, (tx) =>
      listDueChecklists(tx, w.managerA1, { storeId: w.storeA, businessDate: tomorrow }, { now: afterMidnight }),
    );
    expect(dueTomorrow.due.map((d) => d.template.id)).not.toContain(cashierTpl.id);

    // shareat_app has no DELETE grant on any of the four checklist tables.
    const appDelGrants = await sql`
      select table_name from information_schema.table_privileges
       where grantee = ${APP_ROLE} and privilege_type = 'DELETE'
         and table_name in ('checklist_templates','checklist_template_items','checklist_reports','checklist_report_items')`;
    expect(appDelGrants).toHaveLength(0);
  });
  it('a template is due only before its retirement day, and reports already sent stay visible', async () => {
    const w = await setupWorld();
    const today = toBusinessDate(new Date());
    const yesterday = addDays(today, -1);
    const yesterdayNoon = new Date(businessDayRange(yesterday).start.getTime() + 12 * 3600_000);
    const morning = new Date(businessDayRange(today).start.getTime() + 6 * 3600_000);
    const later = new Date(morning.getTime() + 3600_000);

    const mk = (name: string, positionId: string | null) =>
      asOrg(w.orgId, (tx) =>
        saveChecklistTemplate(
          tx,
          w.managerA1,
          { storeId: w.storeA, shift: 'closing', positionId, name, items: [{ text: 'Lock up' }] },
          { now: yesterdayNoon },
        ),
      );
    const anyoneSent = await mk('Anyone sent', null);
    const cashierSent = await mk('Cashier sent', w.posCashierId);
    const cashierUnsent = await mk('Cashier unsent', w.posCashierId);

    const send = (tpl: typeof anyoneSent) =>
      asOrg(w.orgId, (tx) =>
        submitChecklist(
          tx,
          w.staffSubmitA,
          { reportId: randomUUID(), storeId: w.storeA, templateId: tpl.id, items: [{ templateItemId: tpl.items[0]!.id, done: true }] },
          { now: morning },
        ),
      );
    const anyoneReport = (await send(anyoneSent)).report.id;
    const cashierReport = (await send(cashierSent)).report.id;

    for (const tpl of [anyoneSent, cashierSent, cashierUnsent]) {
      await asOrg(w.orgId, (tx) =>
        saveChecklistTemplate(
          tx,
          w.managerA1,
          {
            id: tpl.id,
            storeId: w.storeA,
            shift: 'closing',
            positionId: tpl.template.positionId,
            name: tpl.template.name,
            isActive: false,
            items: [{ id: tpl.items[0]!.id, text: 'Lock up' }],
          },
          { now: later },
        ),
      );
    }

    const list = (actor: Actor, businessDate: string) =>
      asOrg(w.orgId, (tx) => listDueChecklists(tx, actor, { storeId: w.storeA, businessDate }, { now: later }));
    const all = [anyoneSent.id, cashierSent.id, cashierUnsent.id].sort();

    for (const actor of [w.managerA1, w.staffSubmitA, w.staffKitchenA]) {
      const res = await list(actor, today);
      expect(res.due).toHaveLength(0);
      expect(res.missing).toHaveLength(0);
    }
    expect((await list(w.managerA1, yesterday)).due.map((d) => d.template.id).sort()).toEqual(all);

    const visible = async (actor: Actor) => (await list(actor, today)).submitted.map((r) => r.report.id).sort();
    const both = [anyoneReport, cashierReport].sort();
    expect(await visible(w.managerA1)).toEqual(both);
    expect(await visible(w.staffSubmitA)).toEqual(both);
    expect(await visible(w.staffKitchenA)).toEqual([anyoneReport]);

    await sql`
      delete from employment_positions where employment_id in
        (select id from employments where person_id = ${w.staffSubmitA.personId})`;
    expect(await visible(w.staffSubmitA)).toEqual(both);
  });

  async function overlap(orgId: string, first: (tx: Tx) => Promise<unknown>, second: (tx: Tx) => Promise<unknown>) {
    let release!: () => void;
    let ran!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const firstRan = new Promise<void>((r) => (ran = r));
    const a = asOrg(orgId, async (tx) => {
      const v = await first(tx);
      ran();
      await held;
      return v;
    });
    await Promise.race([firstRan, a]);
    const b = asOrg(orgId, second);
    const settled = Promise.allSettled([a, b]);
    try {
      await expect
        .poll(
          async () =>
            (await sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`).length,
          { timeout: 5000 },
        )
        .toBeGreaterThan(0);
    } finally {
      release();
    }
    return settled;
  }

  async function sentReport(w: Awaited<ReturnType<typeof setupWorld>>) {
    const tpl = await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(tx, w.managerA1, { storeId: w.storeA, shift: 'closing', name: uid('Race'), items: [{ text: 'Lock up' }] }),
    );
    const sent = await asOrg(w.orgId, (tx) =>
      submitChecklist(tx, w.staffSubmitA, {
        reportId: randomUUID(),
        storeId: w.storeA,
        templateId: tpl.id,
        items: [{ templateItemId: tpl.items[0]!.id, done: true }],
      }),
    );
    return { reportId: sent.report.id, itemId: sent.items[0]!.id };
  }

  const loserSentence = (r: PromiseSettledResult<unknown>) =>
    r.status === 'rejected' ? (r.reason as { userMessage?: string }).userMessage : 'did not fail';

  const reportRow = async (reportId: string) =>
    (await sql`select status, decided_by from checklist_reports where id = ${reportId}`)[0]!;

  it('accept against send back of the same report: exactly one wins', async () => {
    const w = await setupWorld();
    for (const acceptFirst of [true, false]) {
      const { reportId, itemId } = await sentReport(w);
      const accept = (tx: Tx) => acceptChecklist(tx, w.managerA1, { reportId, storeId: w.storeA });
      const sendBack = (tx: Tx) =>
        sendBackChecklist(tx, w.managerA2, { reportId, storeId: w.storeA, note: 'Redo', itemIds: [itemId] });
      const [a, b] = await overlap(w.orgId, acceptFirst ? accept : sendBack, acceptFirst ? sendBack : accept);
      expect(a.status).toBe('fulfilled');
      expect(loserSentence(b)).toBe(
        acceptFirst
          ? 'An accepted checklist never changes.'
          : 'A sent-back checklist must be resubmitted before it can be accepted.',
      );
      expect(await reportRow(reportId)).toMatchObject(
        acceptFirst
          ? { status: 'accepted', decided_by: w.managerA1.personId }
          : { status: 'sent_back', decided_by: w.managerA2.personId },
      );
    }
  });

  it('two people resubmitting one sent-back report: exactly one wins and cannot accept it', async () => {
    const w = await setupWorld();
    const { reportId, itemId } = await sentReport(w);
    await asOrg(w.orgId, (tx) =>
      sendBackChecklist(tx, w.admin, { reportId, storeId: w.storeA, note: 'Redo', itemIds: [itemId] }),
    );
    const resubmit = (actor: Actor) => (tx: Tx) =>
      resubmitChecklist(tx, actor, { reportId, storeId: w.storeA, items: [{ itemId, done: true }] });
    const [a, b] = await overlap(w.orgId, resubmit(w.managerA1), resubmit(w.managerA2));
    expect(a.status).toBe('fulfilled');
    expect(loserSentence(b)).toBe('Only a sent-back checklist can be resubmitted.');
    const [item] = await sql`select answered_by from checklist_report_items where id = ${itemId}`;
    expect(item!.answered_by).toBe(w.managerA1.personId);
    const own = await expectRefused(asOrg(w.orgId, (tx) => acceptChecklist(tx, w.managerA1, { reportId, storeId: w.storeA })));
    expect(own.userMessage).toMatch(/submitted or filled in yourself/i);
    expect(await reportRow(reportId)).toMatchObject({ status: 'submitted', decided_by: null });
  });

  it('submit and the due list share one rule: a list retired today still takes yesterday, one created today does not', async () => {
    const w = await setupWorld();
    const today = toBusinessDate(new Date());
    const yesterday = addDays(today, -1);
    const todayStart = businessDayRange(today).start.getTime();
    const early = new Date(todayStart + 5 * 3600_000);
    const save = (name: string, now: Date, extra: { id?: string; itemId?: string; isActive?: boolean } = {}) =>
      asOrg(w.orgId, (tx) =>
        saveChecklistTemplate(
          tx,
          w.managerA1,
          { id: extra.id, storeId: w.storeA, shift: 'closing', name, isActive: extra.isActive, items: [{ id: extra.itemId, text: 'Lock up' }] },
          { now },
        ),
      );
    const send = (tpl: Awaited<ReturnType<typeof save>>, businessDate: string) =>
      asOrg(w.orgId, (tx) =>
        submitChecklist(
          tx,
          w.staffSubmitA,
          { reportId: randomUUID(), storeId: w.storeA, templateId: tpl.id, businessDate, items: [{ templateItemId: tpl.items[0]!.id, done: true }] },
          { now: early },
        ),
      );

    const retired = await save('Retired today', new Date(businessDayRange(yesterday).start.getTime() + 3600_000));
    await save('Retired today', new Date(todayStart + 3600_000), { id: retired.id, itemId: retired.items[0]!.id, isActive: false });
    expect((await send(retired, yesterday)).report.businessDate).toBe(yesterday);
    expect((await expectRefused(send(retired, today))).userMessage).toMatch(/retired/i);

    const fresh = await save('Created today', new Date(todayStart + 3600_000));
    expect((await expectRefused(send(fresh, yesterday))).userMessage).toBe('That checklist did not exist yet on that date.');
    expect((await send(fresh, today)).report.businessDate).toBe(today);
  });

  it('the same report id submitted twice at the same moment: the second gets the first result', async () => {
    const w = await setupWorld();
    const tpl = await asOrg(w.orgId, (tx) =>
      saveChecklistTemplate(tx, w.managerA1, { storeId: w.storeA, shift: 'closing', name: uid('Twice'), items: [{ text: 'Lock up' }] }),
    );
    const reportId = randomUUID();
    const submit = (tx: Tx) =>
      submitChecklist(tx, w.staffSubmitA, { reportId, storeId: w.storeA, templateId: tpl.id, items: [{ templateItemId: tpl.items[0]!.id, done: true }] });
    const [a, b] = await overlap(w.orgId, submit, submit);
    expect([a.status, loserSentence(b)]).toEqual(['fulfilled', 'did not fail']);
    const reportOf = (r: PromiseSettledResult<unknown>) => (r as PromiseFulfilledResult<{ report: { id: string } }>).value.report.id;
    expect(reportOf(b)).toBe(reportOf(a));
    const rows = await sql`select count(*)::int as n from checklist_reports where template_id = ${tpl.id}`;
    expect(rows[0]!.n).toBe(1);
  });
});

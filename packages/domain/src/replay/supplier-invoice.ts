/**
 * T-732 R1b S1 - the `supplier_invoice` replay kind: a v1 ERP `stores/{id}/receipts/{id}` document (`ReceiptPlain`, a SUPPLIER INVOICE: docs/GLOSSARY.md) becomes a v2 supplier invoice.
 * docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Kind 1").
 *
 * ## How an invoice lands
 *  1. Every field is judged by `classifyReceipt` (packages/etl/src/replay/v1-receipt-fields.ts): a voided v1 receipt is refused "voided in v1" (an EXPECTED refusal, grey on the match
 *     page); a field the table does not know refuses "unknown v1 field <name>"; the supplier must be linked, the date real, the total above zero.
 *  2. The proof photo is read through the INJECTED reader and copied through the upload broker (`uploadFile`), shrunk under the 1 MB image ceiling when needed. A photo that cannot be
 *     had never refuses the invoice: it lands WITHOUT a file and the link records why. Only an unshrinkable oversize image refuses ("photo too large to store").
 *  3. `recordInvoice` (the function the AP screen uses) makes the invoice as the replay actor, so every v2 rule applies and its sentence is the refusal. It lands PENDING always:
 *     there is NO replay self-verify path UNLESS Ian's switch (`v1_replay_settings.verify_old_bills`, ruling Q1, default OFF) is ON: then the replay actor ALONE verifies a bill v1 shows
 *     verified, and only when its photo was copied (`verifyByReplay` below, audited `ap_invoice.verified_by_replay`, no checklist ticks claimed). OFF: it lands pending with `v1Status: 'verified'` on the link.
 *  4. One `replay.supplier_invoice_landed` audit row keeps the v1 provenance (who made / verified it, when, the VAT rate v2 does not store) as text.
 *
 * A wipe voids the invoice through `voidInvoice` (which cascades its draft / posted expenses through the existing primitives), and only if the replay actor created it.
 */
import { auditLogRepo, masterLinksRepo, apRepo, expensesRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import { authorize } from '@shareat/auth';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import type { Actor } from '@shareat/auth';
import { compare, moneyFromLegacyFloat, ZERO, type Money } from '@shareat/core/money';
import { toBusinessDate } from '@shareat/core/datetime';
import { refuse, RefusalError } from '../shared/refusal';
import { recordInvoice, voidInvoice } from '../ap';
import { uploadFile } from '../files';
import { normaliseBusinessDate } from '../../../etl/src/dual-run/week';
import { classifyReceipt } from '../../../etl/src/replay/v1-receipt-fields';
import { SUB_CENTAVO_FLAG, VOIDED_IN_V1 } from './constants';
import { preparePhoto } from './photo';
import { accountLinkFor } from './sales-day';
import type { Landed, Refused, ReplayContext, ReplayKind, ReplayStore, V1Doc, V1Lister } from './types';

/** The v1 field the receipts are listed by (docs/plans/replay-v1-counts-2026-12-14.json, `receipts receiptDate`). */
export const RECEIPT_DATE_FIELD = 'receiptDate';

/**
 * Proves, on ONE sample receipt of the store, that `receiptDate` is stored as text. The range query compares text bounds ('2026-12-01'..'2026-12-31'): against a Firestore Timestamp (or a number)
 * it returns NOTHING, which would look like "no invoices that month" and report every cell green. Returns the plain sentence to refuse with, or null when the type is text (or cannot be sampled).
 */
export async function receiptDateTypeProblem(lister: V1Lister, v1StoreId: string): Promise<string | null> {
  const read = await receiptDateRead(lister, v1StoreId);
  return typeof read === 'string' ? null : read.problem;
}

/** How the invoices of a store can be listed: by text date, or by time (a Firestore Timestamp). Anything else is refused. */
async function receiptDateRead(lister: V1Lister, v1StoreId: string): Promise<'text' | 'time' | { readonly problem: string }> {
  if (!lister.sampleFieldType) return { problem: cannotCheck('invoice', 'supplier invoices') };
  const type = await lister.sampleFieldType(`stores/${v1StoreId}/receipts`, RECEIPT_DATE_FIELD);
  if (type === 'string' || type === 'empty') return 'text';
  if (type === 'timestamp') return lister.listByTime ? 'time' : { problem: 'The old ERP reader cannot list supplier invoices by time, which their timestamp date needs, so they were not read.' };
  return { problem: notText(type, 'invoice', 'supplier invoices') };
}

const cannotCheck = (noun: string, what: string): string => `The old ERP reader cannot check how the ${noun} date is stored, so the ${what} were not read (a date range could silently find nothing).`;
const notText = (type: string, noun: string, what: string): string =>
  `The old ERP stores the ${noun} date as a ${type === 'timestamp' ? 'timestamp' : type === 'number' ? 'number' : 'value that is not text'}, not as text, so asking it for a range of dates would find no ${what} at all and look like an empty month. The ${what} were not read.`;

/** The same both-ends proof for any v1 date field listed as text. `noun` = "invoice date", `what` = what was not read. */
export async function dateTypeProblem(lister: V1Lister, path: string, field: string, noun: string, what: string): Promise<string | null> {
  if (!lister.sampleFieldType) return cannotCheck(noun, what);
  const type = await lister.sampleFieldType(path, field);
  return type === 'string' || type === 'empty' ? null : notText(type, noun, what);
}

/** The v1 statuses the replay knows. Anything else refuses, so a new v1 state is never silently mapped. */
const KNOWN_STATUSES: readonly string[] = ['', 'pending', 'verified', 'voided'];

/** A v1 invoice date: a timestamp (read as milliseconds) is its Manila day, a text is read as typed. Null when it is neither. */
function invoiceDayOf(v: unknown): string | null {
  return typeof v === 'number' && Number.isFinite(v) ? toBusinessDate(new Date(v)) : normaliseBusinessDate(v);
}

function dateOf(doc: V1Doc): string {
  const raw = doc.data[RECEIPT_DATE_FIELD];
  // A value that is no date is returned as typed: the harness's range check drops it if it is outside the range, and `land` refuses it "date is not a real date" if inside.
  return invoiceDayOf(raw) ?? (typeof raw === 'string' ? raw.trim() : '');
}

/** The v1 photo PATH only: a query string or fragment (a `?token=` download credential) is never stored in the audit row or the link. */
export function photoPathOnly(ref: string | null): string | null {
  if (ref === null) return null;
  const cut = ref.search(/[?#]/);
  return (cut === -1 ? ref : ref.slice(0, cut)).trim();
}

/** A v1 money value (a float) as v2 money, or null when it is not a finite number. */
function moneyOf(v: unknown): Money | null {
  return typeof v === 'number' && Number.isFinite(v) ? moneyFromLegacyFloat(v).value : null;
}

/** A fee or VAT figure: absent / zero is `undefined` (the column default decides), a number is v2 money. */
function optionalMoney(v: unknown): string | undefined {
  const m = moneyOf(v);
  return m === null || compare(m, ZERO) === 0 ? undefined : String(m);
}

function text(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

/**
 * Ian's ruling Q1 (16 Dec 2026): the replay actor, and ONLY it, may mark a replayed bill verified when v1 shows it verified - behind the `verify_old_bills` switch (default OFF). The v1 verifier's
 * name and date go to the audit row; no "checked the paper" ticks are claimed (the four attestations stay false; the bill is flagged `replay_verified`). Needs the photo to have been copied,
 * as a person's verification would. The database judges the pair too (trigger `supplier_invoices_replay_verify_requires_actor`), so no other actor and no other state can take this path.
 */
export async function verifyByReplay(
  tx: Tx,
  actor: Actor,
  input: { invoiceId: string; storeId: string; v1Status: string; photoStored: boolean; kept: Readonly<Record<string, unknown>>; v1Path: string },
): Promise<{ verified: boolean }> {
  if (input.v1Status !== 'verified' || !input.photoStored) return { verified: false };
  if (!(await v1ReplayRepo.getVerifyOldBills(tx, actor.orgId))) return { verified: false };
  if ((await v1ReplayRepo.getActorPersonId(tx, actor.orgId)) !== actor.personId) return { verified: false };
  await authorize(tx, actor, 'verify_supplier_invoice', { storeId: input.storeId });
  await apRepo.markInvoiceVerifiedByReplay(tx, actor.orgId, input.invoiceId, { verifiedBy: actor.personId });
  const by = ['verifiedByName', 'verifiedBy', 'verifiedByUid'].map((f) => input.kept[f]).find((v) => typeof v === 'string' && v.trim() !== '');
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'ap_invoice.verified_by_replay',
    storeId: input.storeId,
    entityId: input.invoiceId,
    before: { status: 'pending' },
    after: { status: 'verified', replayVerified: true, v1Path: input.v1Path, v1VerifiedBy: typeof by === 'string' ? by : null, v1VerifiedAt: input.kept['verifiedAt'] ?? null, attestations: 'none claimed' },
    source: 'manual',
  });
  return { verified: true };
}

export const supplierInvoiceKind: ReplayKind = {
  kind: 'supplier_invoice',
  label: 'Supplier invoices',
  order: 30,

  listV1(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<V1Doc[]> {
    if (!lister.listByField) throw refuse('replay: the v1 reader cannot list documents by a field', 'The old ERP reader cannot list documents by a field, which supplier invoices need.');
    const listByField = lister.listByField.bind(lister);
    const path = `stores/${store.v1StoreId}/receipts`;
    return receiptDateRead(lister, store.v1StoreId).then((read) => {
      if (typeof read !== 'string') throw refuse(`replay: receiptDate cannot be listed by date (${store.v1StoreId})`, read.problem);
      return read === 'time' ? lister.listByTime!(path, RECEIPT_DATE_FIELD, from, to) : listByField(path, RECEIPT_DATE_FIELD, from, to);
    });
  },

  v1Amount(doc) {
    // A voided v1 receipt holds no money for v2: it is refused, and its figure is not v1 money for the match.
    if (doc.data['status'] === 'voided') return null;
    return moneyOf(doc.data['totalAmount']);
  },

  v1BusinessDate: dateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, ctx: ReplayContext): Promise<Landed | Refused> {
    const data = doc.data;
    const verdict = classifyReceipt(data);
    if (verdict.voided) return { refused: `${VOIDED_IN_V1}${verdict.voidReason ? ` (${verdict.voidReason})` : ''}: v2 keeps no live invoice for it` };
    if (verdict.unknown.length > 0) return { refused: `unknown v1 field ${verdict.unknown.join(', ')}` };
    if (verdict.problems.length > 0) return { refused: verdict.problems[0]! };
    if (!KNOWN_STATUSES.includes(verdict.status)) return { refused: `unknown v1 status ${JSON.stringify(verdict.status)}` };

    const invoiceDate = invoiceDayOf(data[RECEIPT_DATE_FIELD]);
    if (!invoiceDate) return { refused: 'date is not a real date' };
    const dueRaw = data['dueDate'];
    const dueDate = text(dueRaw) === null ? null : invoiceDayOf(dueRaw);
    if (text(dueRaw) !== null && !dueDate) return { refused: 'the due date is not a real date' };
    const total = moneyOf(data['totalAmount']);
    if (total === null || compare(total, ZERO) <= 0) return { refused: 'total must be greater than zero' };
    const subCentavo = [data['totalAmount'], data['deliveryFee'], data['otherFees'], data['vatAmount']].some((v) => typeof v === 'number' && Number.isFinite(v) && moneyFromLegacyFloat(v).rounded);

    const v1Supplier = text(data['supplierId']);
    const supplierName = text(data['supplierName']) ?? text(data['supplierNameSnapshot']);
    const supplierLink = v1Supplier ? accountLinkFor(await masterLinksRepo.linksFor(tx, actor.orgId, 'supplier'), v1Supplier, store.v1StoreId) : undefined;
    if (!supplierLink) return { refused: `supplier ${supplierName ?? v1Supplier ?? '(none named)'} is not linked to a v2 supplier` };

    // The proof photo. Never a refusal unless an image cannot be shrunk under the ceiling.
    const photoRef = photoPathOnly(verdict.photoRef); // the reader gets the full reference; only the path is ever stored
    const photo = await preparePhoto(ctx.photos, verdict.photoRef);
    if (photo.state === 'too_large') {
      return { refused: `photo too large to store (${photo.megabytes} MB)`, v1Checks: { 'gap.photo (too large)': `${photo.megabytes} MB` } };
    }
    const vatType = text(data['vatType']);
    const made = await recordInvoice(tx, actor, {
      storeId: store.storeId,
      supplierId: supplierLink.v2Id,
      invoiceNo: text(data['receiptNo']),
      invoiceDate,
      dueDate,
      totalAmount: String(total),
      deliveryFee: optionalMoney(data['deliveryFee']) ?? null,
      otherFees: optionalMoney(data['otherFees']) ?? null,
      notes: text(data['notes']),
      receiptFileId: null,
      // `vatRate` and `vatExclusiveAmount` are never passed: v2 stores no rate and derives the exclusive figure (a contradicting one is refused).
      ...(vatType ? { vatType: vatType as 'vatable', vatAmount: optionalMoney(data['vatAmount']) ?? null } : {}),
      ...(typeof data['isOfficialReceipt'] === 'boolean' ? { isOfficialReceipt: data['isOfficialReceipt'] } : {}),
    });

    // The photo is stored only AFTER the record was accepted, so a refused invoice leaves no bytes behind; it is attached in the same transaction, before any verification looks for it.
    if (photo.state === 'stored') {
      const stored = await uploadFile(tx, actor, { purpose: 'receipt_photo', storeId: store.storeId, contentType: photo.contentType, bytes: photo.bytes });
      await apRepo.attachReceiptFile(tx, actor.orgId, made.id, stored.fileId);
    }

    const replayVerified = (await verifyByReplay(tx, actor, { invoiceId: made.id, storeId: store.storeId, v1Status: verdict.status, photoStored: photo.state === 'stored', kept: verdict.kept, v1Path: doc.path })).verified;
    const invoice = await apRepo.getSupplierInvoiceById(tx, actor.orgId, made.id);
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'replay.supplier_invoice_landed',
      storeId: store.storeId,
      entityId: made.id,
      before: null,
      after: {
        v1Path: doc.path,
        businessDate: invoiceDate,
        v1Status: verdict.status || null,
        v1Total: String(total),
        v2Total: invoice?.totalAmount ?? null,
        v1Kept: verdict.kept,
        photo: photo.state === 'stored' ? { state: 'stored', ref: photoRef, sha256: photo.sha256, v1Bytes: photo.originalBytes, v2Bytes: photo.bytes.length } : { state: photo.state, ref: photoRef },
        verifiedInV1: verdict.status === 'verified',
        replayVerified,
      },
      source: 'manual',
    });

    const photoCheck =
      photo.state === 'stored'
        ? { state: 'stored', ref: photoRef, sha256: photo.sha256, v1Bytes: photo.originalBytes, v2Bytes: photo.bytes.length }
        : { state: photo.state === 'none' ? 'missing' : photo.state, ref: photoRef };
    return {
      v2Table: 'supplier_invoices',
      v2Id: made.id,
      v1Checks: {
        ...verdict.checks,
        ...(verdict.status === 'verified' ? { v1Status: 'verified' } : {}),
        ...(replayVerified ? { replayVerified: true } : {}),
        photo: photoCheck,
        ...(subCentavo ? { [SUB_CENTAVO_FLAG]: true } : {}),
        ...(made.duplicateWarning ? { duplicateWarning: made.duplicateWarning } : {}),
      },
    };
  },

  v2Totals(tx, orgId, input) {
    return v1ReplayRepo.supplierInvoiceTotalsOfLinks(tx, orgId, input);
  },

  async wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string) {
    if (link.v2Table !== 'supplier_invoices' || !link.v2Id) return { blocked: 'the link does not name a supplier invoice' };
    const invoice = await apRepo.getSupplierInvoiceById(tx, actor.orgId, link.v2Id);
    if (!invoice || invoice.status === 'voided') return 'wiped'; // nothing left to take back
    // The one safety rule of a wipe: only what the replay itself made, and only while no person has built on it.
    if (invoice.createdBy !== actor.personId) return { blocked: 'that supplier invoice was not created by the replay, so it is left alone' };
    const replayVerified = invoice.status === 'verified' && invoice.verifiedBy === actor.personId;
    if (invoice.status !== 'pending' && !replayVerified) return { blocked: `that supplier invoice is ${invoice.status} (a person acted on it after the replay), so it is left alone` };
    for (const e of await apRepo.liveExpensesForInvoice(tx, actor.orgId, invoice.id)) {
      const row = await expensesRepo.getExpenseById(tx, actor.orgId, e.id);
      if (row && row.createdBy === actor.personId && row.approvedBy !== null && row.approvedBy !== actor.personId) return { blocked: 'a person approved an expense on that supplier invoice after the replay, so the invoice is left alone' };
      if (!row || row.createdBy !== actor.personId) return { blocked: 'an expense a person recorded on that supplier invoice is still live, so the invoice is left alone' };
    }
    try {
      await voidInvoice(tx, actor, { invoiceId: invoice.id, reason: `Withdrawn by the v1 replay wipe (run ${runId})` });
    } catch (e) {
      if (e instanceof RefusalError) return { blocked: e.userMessage };
      throw e;
    }
    return 'wiped';
  },
};

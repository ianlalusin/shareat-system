/** T-729 S3 - what the Vouchers page reads. Every function authorizes `manage_vouchers` first. */
import { authorize, type Actor } from '@shareat/auth';
import { storesRepo, vouchersRepo, type Paged, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { readRules, uuidInput } from '../pos/shared';

/** T-737 S4: one page (50) of the batches, `f` = the created-at range (instants), the name box and the page. */
export async function listVoucherBatches(tx: Tx, actor: Actor, f: Omit<vouchersRepo.BatchesFilter, 'id'> = {}): Promise<Paged<vouchersRepo.BatchSummary>> {
  await authorize(tx, actor, 'manage_vouchers', {});
  return vouchersRepo.listBatches(tx, actor.orgId, f);
}

export interface VoucherBatchDetail {
  readonly batch: vouchersRepo.BatchSummary;
  readonly codes: vouchersRepo.VoucherListRow[];
  readonly storeNames: string[] | null;
}

export async function loadVoucherBatch(tx: Tx, actor: Actor, batchId: string): Promise<VoucherBatchDetail> {
  await authorize(tx, actor, 'manage_vouchers', {});
  const id = uuidInput(batchId, 'The batch');
  const batch = (await vouchersRepo.listBatches(tx, actor.orgId, { id })).rows[0];
  if (!batch) throw refuse('voucher: batch not found', 'That batch of vouchers does not exist.');
  const codes = await vouchersRepo.listCodes(tx, actor.orgId, id);
  const stores = await storesRepo.listForOrg(tx, actor.orgId);
  const storeNames = batch.storeIds === null ? null : batch.storeIds.map((s) => stores.find((x) => x.id === s)?.name ?? 'a closed store');
  return { batch, codes, storeNames };
}

/** The month's vouchers used and food cost booked, by reason and store. `month` is YYYY-MM. */
export async function voucherMonthSummary(tx: Tx, actor: Actor, month: string): Promise<vouchersRepo.MonthSummaryRow[]> {
  await authorize(tx, actor, 'manage_vouchers', {});
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw refuse('voucher: bad month', 'Choose a month.');
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  const to = `${month}-${String(last).padStart(2, '0')}`;
  const { businessDayStartHour } = await readRules(tx, actor.orgId, to, undefined);
  return vouchersRepo.monthSummary(tx, actor.orgId, `${month}-01`, to, businessDayStartHour);
}

/** What the Issue dialog needs: the a-la-carte items to pick from and the stores. */
export async function voucherIssueOptions(tx: Tx, actor: Actor): Promise<{ items: { id: string; name: string }[]; stores: { id: string; name: string }[] }> {
  await authorize(tx, actor, 'manage_vouchers', {});
  const items = (await vouchersRepo.listALaCarteItems(tx, actor.orgId)).map((i) => ({ id: i.id, name: i.name }));
  const stores = (await storesRepo.listForOrg(tx, actor.orgId)).filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name }));
  return { items, stores };
}

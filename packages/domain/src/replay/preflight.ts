/**
 * T-732 R1b S1 - the preflight card for the money kinds (supplier invoices now; expenses and supplier payments in S2/S3). docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Match page").
 * Each item is green, amber (the run goes ahead and says what will be missing) or red (the run would only refuse; the sentence says what to fix). Gate first: `run_legacy_replay`.
 */
import { authorize, type Actor } from '@shareat/auth';
import { masterLinksRepo, posV1Repo, v1ReplayRepo, type Tx } from '@shareat/db';
import { addDays } from '../../../etl/src/dual-run/week';
import { receiptDateTypeProblem } from './supplier-invoice';
import type { V1Lister } from './types';

export interface ReplayPreflightItem {
  readonly key: 'periods' | 'suppliers' | 'photos' | 'verification' | 'accounts' | 'receiptDate';
  readonly label: string;
  readonly state: 'green' | 'amber' | 'red';
  readonly detail: string;
}

/** The first date in [from, to] that no OPEN fiscal period covers, or null. Pure. */
export function firstUncoveredDay(periods: readonly { startsOn: string; endsOn: string; status: string }[], from: string, to: string): string | null {
  const open = periods.filter((p) => p.status === 'open').sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  let cursor = from;
  while (cursor.localeCompare(to) <= 0) {
    const p = open.find((x) => x.startsOn.localeCompare(cursor) <= 0 && x.endsOn.localeCompare(cursor) >= 0);
    if (!p) return cursor;
    cursor = addDays(p.endsOn, 1);
  }
  return null;
}

export async function loadPreflight(
  tx: Tx,
  actor: Actor,
  input: { readonly from: string; readonly to: string; /** Whether a v1 photo reader is wired on this server. */ readonly photosReadable: boolean; /** One real read through the live reader. When given it decides the photos item; absent, the item can only be amber. */ readonly photoProbe?: () => Promise<{ readonly state: 'ok' | 'no_key' | 'bad_key' | 'forbidden' | 'missing' | 'unavailable' | 'timeout' }>; /** The v1 reader, to prove how the old ERP stores the invoice date. Absent = it cannot be proved here. */ readonly lister?: V1Lister },
): Promise<ReplayPreflightItem[]> {
  await authorize(tx, actor, 'run_legacy_replay');
  const periods = await v1ReplayRepo.periodsOverlapping(tx, actor.orgId, input.from, input.to);
  const gap = firstUncoveredDay(periods, input.from, input.to);
  const suppliers = (await masterLinksRepo.linksFor(tx, actor.orgId, 'supplier')).length;
  const accounts = (await masterLinksRepo.linksFor(tx, actor.orgId, 'money_account')).length;
  const verifyOldBills = await v1ReplayRepo.getVerifyOldBills(tx, actor.orgId);
  const v1Store = (await posV1Repo.listLiveLinks(tx, actor.orgId)).find((l) => l.v1ErpStoreId !== null)?.v1ErpStoreId ?? null;
  let dateItem: ReplayPreflightItem;
  if (!input.lister?.sampleFieldType || !v1Store) {
    dateItem = { key: 'receiptDate', label: 'Old invoice dates readable', state: 'amber', detail: 'The way the old ERP stores the invoice date could not be checked here. Supplier invoices refuse to run if it is neither text nor a timestamp.' };
  } else {
    try {
      const problem = await receiptDateTypeProblem(input.lister, v1Store);
      dateItem = problem
        ? { key: 'receiptDate', label: 'Old invoice dates readable', state: 'red', detail: problem }
        : { key: 'receiptDate', label: 'Old invoice dates readable', state: 'green', detail: 'The old ERP stores the invoice date as a timestamp or as text, so a date range finds the invoices.' };
    } catch {
      dateItem = { key: 'receiptDate', label: 'Old invoice dates readable', state: 'amber', detail: 'The old ERP could not be reached to check how it stores the invoice date.' };
    }
  }
  const photoItem = await photosItem(input.photosReadable, input.photoProbe);
  return [
    dateItem,
    gap === null
      ? { key: 'periods', label: 'Fiscal periods open', state: 'green', detail: `Every day from ${input.from} to ${input.to} is in an open month.` }
      : { key: 'periods', label: 'Fiscal periods open', state: 'red', detail: `${gap} is in a month that is closed or missing, and the replay cannot post into a closed month. Open it first.` },
    suppliers > 0
      ? { key: 'suppliers', label: 'Suppliers linked', state: 'green', detail: `${suppliers} old suppliers are linked to v2 suppliers.` }
      : { key: 'suppliers', label: 'Suppliers linked', state: 'red', detail: 'No old supplier is linked to a v2 supplier yet, so every invoice would be refused. Link the suppliers first.' },
    photoItem,
    verifyOldBills
      ? { key: 'verification', label: 'Verification of old invoices', state: 'amber', detail: 'Verify old bills is ON: a bill v1 shows verified, whose photo was copied, is marked verified by the replay (v1 verifier and date in the log, no checklist ticks). Bills without a photo stay pending.' }
      : { key: 'verification', label: 'Verification of old invoices', state: 'green', detail: 'Verify old bills is OFF: invoices land as pending and their expenses as drafts. A person verifies in v2 (that posts the drafts).' },
    accounts > 0
      ? { key: 'accounts', label: 'Money accounts linked', state: 'green', detail: `${accounts} old accounts are linked to v2 money accounts.` }
      : { key: 'accounts', label: 'Money accounts linked', state: 'amber', detail: 'No old account is linked to a v2 money account, so online expenses will be refused. Cash expenses use the store cashier / office cash account.' },
  ];
}

const PHOTO_AMBER = 'The old ERP photo folder was not proved readable, so invoices may land without their photo and v2 will not let anyone verify one until a photo is added. ';
const PHOTO_CAUSE: Record<'no_key' | 'bad_key' | 'forbidden' | 'missing' | 'unavailable' | 'timeout', string> = {
  no_key: 'No key for the old ERP storage is set on this server.',
  bad_key: 'The key for the old ERP storage could not be read or is not valid.',
  forbidden: 'The key is valid but has no permission to read the old photo folder (403).',
  missing: 'The old photo folder answered but holds nothing to read (404).',
  unavailable: 'The old photo folder could not be reached.',
  timeout: 'The photo storage did not answer in time.',
};

/** Green only after one real read succeeded; an env var alone is never green. */
async function photosItem(photosReadable: boolean, probe: ReplayPreflightInputProbe | undefined): Promise<ReplayPreflightItem> {
  const base = { key: 'photos', label: 'Old photos readable' } as const;
  if (!probe) return { ...base, state: 'amber', detail: PHOTO_AMBER + (photosReadable ? 'A key is set, but a test read was not made here.' : PHOTO_CAUSE.no_key) };
  const r = await probe().catch(() => ({ state: 'unavailable' as const }));
  if (r.state === 'ok') return { ...base, state: 'green', detail: 'A test read of the old ERP photo folder worked.' };
  return { ...base, state: 'amber', detail: PHOTO_AMBER + PHOTO_CAUSE[r.state] };
}
type ReplayPreflightInputProbe = NonNullable<Parameters<typeof loadPreflight>[2]['photoProbe']>;

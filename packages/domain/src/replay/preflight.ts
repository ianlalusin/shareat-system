/**
 * T-732 R1b S1 - the preflight card for the money kinds (supplier invoices now; expenses and supplier payments in S2/S3). docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Match page").
 * Each item is green, amber (the run goes ahead and says what will be missing) or red (the run would only refuse; the sentence says what to fix). Gate first: `run_legacy_replay`.
 */
import { authorize, type Actor } from '@shareat/auth';
import { masterLinksRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import { addDays } from '../../../etl/src/dual-run/week';

export interface ReplayPreflightItem {
  readonly key: 'periods' | 'suppliers' | 'photos' | 'verification' | 'accounts';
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
  input: { readonly from: string; readonly to: string; /** Whether a v1 photo reader is wired on this server. */ readonly photosReadable: boolean },
): Promise<ReplayPreflightItem[]> {
  await authorize(tx, actor, 'run_legacy_replay');
  const periods = await v1ReplayRepo.periodsOverlapping(tx, actor.orgId, input.from, input.to);
  const gap = firstUncoveredDay(periods, input.from, input.to);
  const suppliers = (await masterLinksRepo.linksFor(tx, actor.orgId, 'supplier')).length;
  const accounts = (await masterLinksRepo.linksFor(tx, actor.orgId, 'money_account')).length;
  const verifyOldBills = await v1ReplayRepo.getVerifyOldBills(tx, actor.orgId);
  return [
    gap === null
      ? { key: 'periods', label: 'Fiscal periods open', state: 'green', detail: `Every day from ${input.from} to ${input.to} is in an open month.` }
      : { key: 'periods', label: 'Fiscal periods open', state: 'red', detail: `${gap} is in a month that is closed or missing, and the replay cannot post into a closed month. Open it first.` },
    suppliers > 0
      ? { key: 'suppliers', label: 'Suppliers linked', state: 'green', detail: `${suppliers} old suppliers are linked to v2 suppliers.` }
      : { key: 'suppliers', label: 'Suppliers linked', state: 'red', detail: 'No old supplier is linked to a v2 supplier yet, so every invoice would be refused. Link the suppliers first.' },
    input.photosReadable
      ? { key: 'photos', label: 'Old photos readable', state: 'green', detail: 'The old ERP photo folder can be read.' }
      : { key: 'photos', label: 'Old photos readable', state: 'amber', detail: 'The old photo folder cannot be read on this server, so every invoice will land without its photo and v2 will not let anyone verify it until a photo is added.' },
    verifyOldBills
      ? { key: 'verification', label: 'Verification of old invoices', state: 'amber', detail: 'Verify old bills is ON: a bill v1 shows verified, whose photo was copied, is marked verified by the replay (v1 verifier and date in the log, no checklist ticks). Bills without a photo stay pending.' }
      : { key: 'verification', label: 'Verification of old invoices', state: 'green', detail: 'Verify old bills is OFF: invoices land as pending and their expenses as drafts. A person verifies in v2 (that posts the drafts).' },
    accounts > 0
      ? { key: 'accounts', label: 'Money accounts linked', state: 'green', detail: `${accounts} old accounts are linked to v2 money accounts.` }
      : { key: 'accounts', label: 'Money accounts linked', state: 'amber', detail: 'No old account is linked to a v2 money account, so online expenses will be refused. Cash expenses use the store cashier / office cash account.' },
  ];
}

'use server';

/**
 * Server actions for `/salary-advances`. T-678. The gates and every refusal sentence live in the domain (`recordSalaryAdvance` and friends); an action only reads the form,
 * calls once inside one transaction and redirects AFTER its `try`. The record, void and repay forms carry a `requestId` minted once per render, so a double tap cannot pay twice.
 */
import { recordSalaryAdvance, recordSalaryAdvanceRepayment, setSalaryAdvancePolicy, voidSalaryAdvance } from '@shareat/domain';
import { revalidatePath } from 'next/cache';
import { requireActor } from '../../lib/session';
import { errorMessage } from '../../lib/constraint-messages';
import { redirectWithFlash } from '../../lib/flash';
import { withOrgPrincipal } from './lib';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const page = (storeId: string, person?: string): string =>
  UUID.test(storeId) ? `/salary-advances?store=${storeId}${person && UUID.test(person) ? `&person=${person}` : ''}` : '/salary-advances';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function recordAdvanceAction(fd: FormData): Promise<void> {
  const storeId = str(fd, 'storeId');
  const actor = await requireActor(page(storeId));
  let ok: string;
  try {
    const r = await withOrgPrincipal(actor.orgId, (tx) =>
      recordSalaryAdvance(tx, actor, {
        storeId,
        personId: str(fd, 'personId'),
        amount: str(fd, 'amount'),
        reason: str(fd, 'reason'),
        moneyAccountId: str(fd, 'moneyAccountId'),
        requestId: str(fd, 'requestId'),
        overrideReason: str(fd, 'overrideReason') || null,
      }),
    );
    ok = r.replayed
      ? 'That advance was already recorded. Nothing was paid twice.'
      : `Advance recorded. Hand over the cash. It will be taken from their pay.${r.overridden.length ? ' You went past a store limit; your reason was saved.' : ''}${r.warning ? ` ⚠️ ${r.warning}` : ''}`;
  } catch (err) {
    return await redirectWithFlash(page(storeId), {}, { error: errorMessage(err) });
  }
  revalidatePath('/salary-advances');
  return await redirectWithFlash(page(storeId), {}, { ok });
}

export async function voidAdvanceAction(fd: FormData): Promise<void> {
  const storeId = str(fd, 'storeId');
  const person = str(fd, 'personId');
  const actor = await requireActor(page(storeId, person));
  try {
    await withOrgPrincipal(actor.orgId, (tx) => voidSalaryAdvance(tx, actor, { advanceId: str(fd, 'advanceId'), reason: str(fd, 'reason') }));
  } catch (err) {
    return await redirectWithFlash(page(storeId, person), {}, { error: errorMessage(err) });
  }
  revalidatePath('/salary-advances');
  return await redirectWithFlash(page(storeId, person), {}, { ok: 'Advance voided. The cash is back on the books and nothing will be taken from pay.' });
}

export async function repayAdvanceAction(fd: FormData): Promise<void> {
  const storeId = str(fd, 'storeId');
  const person = str(fd, 'personId');
  const actor = await requireActor(page(storeId, person));
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      recordSalaryAdvanceRepayment(tx, actor, { storeId, personId: person, amount: str(fd, 'amount'), moneyAccountId: str(fd, 'moneyAccountId'), requestId: str(fd, 'requestId') }),
    );
  } catch (err) {
    return await redirectWithFlash(page(storeId, person), {}, { error: errorMessage(err) });
  }
  revalidatePath('/salary-advances');
  return await redirectWithFlash(page(storeId, person), {}, { ok: 'Cash repayment recorded.' });
}

export async function savePolicyAction(fd: FormData): Promise<void> {
  const storeId = str(fd, 'storeId');
  const actor = await requireActor(page(storeId));
  try {
    const days = fd.getAll('weekday').filter((v): v is string => typeof v === 'string').map((v) => Number(v));
    await withOrgPrincipal(actor.orgId, (tx) =>
      setSalaryAdvancePolicy(tx, actor, { storeId, maxPerAdvance: str(fd, 'maxPerAdvance'), maxOwed: str(fd, 'maxOwed'), allowedWeekdays: days.length === 0 ? null : days }),
    );
  } catch (err) {
    return await redirectWithFlash(page(storeId), {}, { error: errorMessage(err) });
  }
  revalidatePath('/salary-advances');
  return await redirectWithFlash(page(storeId), {}, { ok: 'Salary advance limits saved for this store.' });
}

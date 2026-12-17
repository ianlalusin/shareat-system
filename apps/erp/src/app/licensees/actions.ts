'use server';

/**
 * Server actions for `/licensees`. T-693. The gates and every refusal sentence live in the domain (`setLicenceRate` and friends); an action only reads the form, calls once inside one
 * transaction and redirects AFTER its `try`.
 */
import { authorize } from '@shareat/auth';
import { assertFieldRules, prepareLicenceFee, setLicenceBillingDay, setLicenceRate, voidLicenceFeeDraft } from '@shareat/domain';
import { LICENSEE_FEE_VOID_RULES } from '@shareat/domain/field-rules';
import { revalidatePath } from 'next/cache';
import { requireActor } from '../../lib/session';
import { errorMessage } from '../../lib/constraint-messages';
import { redirectWithFlash } from '../../lib/flash';
import { withActorPrincipal } from '../expenses/lib';

const PAGE = '/licensees';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function setRateAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  try {
    await withActorPrincipal(actor.orgId, actor.personId, (tx) =>
      setLicenceRate(tx, actor, { agreementId: str(fd, 'agreementId'), effectiveFrom: str(fd, 'effectiveFrom'), ratePercent: str(fd, 'ratePercent') }),
    );
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok: 'The new percentage is saved. It applies from the month you picked; earlier months keep their old one.' });
}

export async function setBillingDayAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  try {
    await withActorPrincipal(actor.orgId, actor.personId, (tx) => setLicenceBillingDay(tx, actor, { agreementId: str(fd, 'agreementId'), billingDay: Number(str(fd, 'billingDay')) }));
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok: 'The billing day is saved.' });
}

export async function prepareFeeAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  let ok: string;
  try {
    const r = await withActorPrincipal(actor.orgId, actor.personId, (tx) => prepareLicenceFee(tx, actor, { agreementId: str(fd, 'agreementId'), month: str(fd, 'month') }));
    ok = `The fee is prepared as a draft: ${r.daysCounted} verified ${r.daysCounted === 1 ? 'day' : 'days'}, ${r.ratePercent}% of the gross. Nothing is posted to the books.`;
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok });
}

export async function voidFeeAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  try {
    await withActorPrincipal(actor.orgId, actor.personId, async (tx) => {
      await authorize(tx, actor, 'manage_licensee_agreements');
      assertFieldRules(LICENSEE_FEE_VOID_RULES, fd);
      await voidLicenceFeeDraft(tx, actor, { invoiceId: str(fd, 'invoiceId'), reason: str(fd, 'reason') });
    });
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok: 'The draft is voided. That month can be prepared again.' });
}

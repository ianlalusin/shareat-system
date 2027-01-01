/**
 * T-801 section 5 - reusable voucher terms, and the one thing of an issued batch that may change: its terms. Every function authorizes `manage_vouchers` FIRST and audits what it wrote.
 * Choosing a template copies its text into the batch, so a later change to a template never changes an issued voucher.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, vouchersRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { uuidInput } from '../pos/shared';
import { checkTerms } from './terms-text';

export type VoucherTermsTemplate = vouchersRepo.TermsTemplateRow;

const NAME_MAX = 60;

export async function listVoucherTermsTemplates(tx: Tx, actor: Actor): Promise<VoucherTermsTemplate[]> {
  await authorize(tx, actor, 'manage_vouchers', {});
  return vouchersRepo.listTemplates(tx, actor.orgId);
}

/** With `id`: changes that template. Without: a template of the same name (any case) is updated, otherwise a new one is added. */
export async function saveVoucherTermsTemplate(tx: Tx, actor: Actor, input: { id?: string; name: string; body: string }): Promise<{ id: string; updated: boolean }> {
  await authorize(tx, actor, 'manage_vouchers', {});
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 1 || name.length > NAME_MAX) throw refuse('voucher: bad template name', `Give the template a name of 1 to ${NAME_MAX} characters.`);
  const body = checkTerms(input.body);
  if (body === null) throw refuse('voucher: empty template', 'Type the terms of the template.');
  const all = await vouchersRepo.listTemplates(tx, actor.orgId);
  const sameName = all.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const target = input.id === undefined ? sameName : all.find((t) => t.id === uuidInput(input.id, 'The template'));
  if (input.id !== undefined && !target) throw refuse('voucher: template not found', 'That template does not exist any more.');
  if (sameName && sameName.id !== target?.id) throw refuse('voucher: template name taken', `There is already a template called ${sameName.name}.`);
  if (target) {
    await vouchersRepo.updateTemplate(tx, actor.orgId, target.id, { name, body });
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      storeId: null,
      source: 'web',
      action: 'voucher.terms_template_saved', entityId: target.id, before: { name: target.name, body: target.body }, after: { name, body } });
    return { id: target.id, updated: true };
  }
  const id = await vouchersRepo.insertTemplate(tx, actor.orgId, { name, body });
  if (!id) throw refuse('voucher: template name taken (race)', `There is already a template called ${name}.`);
  await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      storeId: null,
      source: 'web',
      action: 'voucher.terms_template_saved', entityId: id, before: null, after: { name, body } });
  return { id, updated: false };
}

export async function retireVoucherTermsTemplate(tx: Tx, actor: Actor, input: { id: string }): Promise<void> {
  await authorize(tx, actor, 'manage_vouchers', {});
  const id = uuidInput(input.id, 'The template');
  if (!(await vouchersRepo.retireTemplate(tx, actor.orgId, id))) throw refuse('voucher: template not found', 'That template does not exist any more.');
  await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      storeId: null,
      source: 'web',
      action: 'voucher.terms_template_retired', entityId: id, before: { active: true }, after: { active: false } });
}

/** Cards already printed keep the old terms. */
export async function updateVoucherBatchTerms(tx: Tx, actor: Actor, input: { batchId: string; terms: string }): Promise<void> {
  await authorize(tx, actor, 'manage_vouchers', {});
  const id = uuidInput(input.batchId, 'The batch');
  const batch = await vouchersRepo.getBatch(tx, actor.orgId, id);
  if (!batch) throw refuse('voucher: batch not found', 'That batch of vouchers does not exist.');
  const terms = checkTerms(input.terms);
  if (terms === batch.terms) return;
  await vouchersRepo.setBatchTerms(tx, actor.orgId, id, terms);
  await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      storeId: null,
      source: 'web',
      action: 'voucher.terms_changed', entityId: id, before: { terms: batch.terms }, after: { terms } });
}

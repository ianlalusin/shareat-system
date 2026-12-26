'use server';

/** T-779 / WO-16 - request adapters for the checklist screens. Every rule, and every right, is the domain function's. */
import { revalidatePath } from 'next/cache';
import {
  acceptChecklist,
  resubmitChecklist,
  sendBackChecklist,
  submitChecklist,
  type AcceptChecklistInput,
  type ResubmitChecklistInput,
  type SendBackChecklistInput,
  type SubmitChecklistInput,
} from '@shareat/domain';
import type { Actor } from '@shareat/auth';
import type { Tx } from '@shareat/db';
import { errorMessage } from '@/lib/constraint-messages';
import { requireActor } from '../../lib/session';
import { withOrgPrincipal } from '../expenses/lib';
import type { ActionResult } from './use-send';

async function answer(actor: Actor, run: (tx: Tx) => Promise<unknown>): Promise<ActionResult> {
  try {
    await withOrgPrincipal(actor.orgId, run);
    revalidatePath('/checklists', 'layout');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function submitChecklistAction(input: SubmitChecklistInput): Promise<ActionResult> {
  const actor = await requireActor('/checklists');
  return answer(actor, (tx) => submitChecklist(tx, actor, input));
}

export async function resubmitChecklistAction(input: ResubmitChecklistInput): Promise<ActionResult> {
  const actor = await requireActor('/checklists');
  return answer(actor, (tx) => resubmitChecklist(tx, actor, input));
}

export async function sendBackChecklistAction(input: SendBackChecklistInput): Promise<ActionResult> {
  const actor = await requireActor('/checklists');
  return answer(actor, (tx) => sendBackChecklist(tx, actor, input));
}

export async function acceptChecklistAction(input: AcceptChecklistInput): Promise<ActionResult> {
  const actor = await requireActor('/checklists');
  return answer(actor, (tx) => acceptChecklist(tx, actor, input));
}

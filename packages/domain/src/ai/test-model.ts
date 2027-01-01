/**
 * The Test call. T-640. Before a model may be used, a super admin presses Test: one tiny prompt with one tool, sent with the stored key. It proves the key works, the model name is real
 * and the provider answers, and records whether the model called the tool (`tool_calling` is a fact from this reply, never a table someone typed).
 *
 * Three steps, so no database transaction is held open while the provider thinks: (1) check who may, the cap and open the key; (2) call the provider; (3) log the call and record the result.
 * A failed test records its note and changes nothing else: an active model stays active, an untested model stays unusable.
 */
import type { Actor } from '@shareat/auth';
import { aiHubRepo } from '@shareat/db';
import { catalogueModel, type AiProvider } from '@shareat/ai';
import { gone, refuse } from '../shared/refusal';
import { assertUnderCap, openKey } from './engine';
import { recordTestRun, runTestCall } from './test-run';
import { bareRow, priceOf } from './price';
import { authorizeHub, providerOf, requireMasterKey, settingsOrDefaults, type HubDeps, type TxRunner } from './shared';

export interface TestModelResult {
  ok: boolean;
  toolCalling: boolean;
  latencyMs: number;
  /** A plain sentence for the screen: what happened, and what to do about it. */
  note: string;
}

export async function testAiModel(run: TxRunner, actor: Actor, input: { provider: string; model: string }, deps: HubDeps = {}): Promise<TestModelResult> {
  // 1. who, which model, the cap, the key
  const plan = await run(async (tx) => {
    await authorizeHub(tx, actor);
    const provider: AiProvider = providerOf(input.provider);
    const rows = await aiHubRepo.listModels(tx, actor.orgId);
    const row = rows.find((r) => r.provider === provider && r.model === input.model);
    if (!row && !catalogueModel(provider, input.model)) throw refuse(`ai hub: ${provider}/${input.model.slice(0, 40)} is not on the list`, 'That model is not on the list. Pick one from the list on the screen.');
    requireMasterKey(deps);
    if (!(await aiHubRepo.getKeyMeta(tx, actor.orgId, provider))) throw refuse(`ai hub: no ${provider} key`, 'Add this provider’s key first, then test the model.');
    const settings = settingsOrDefaults(await aiHubRepo.getSettings(tx, actor.orgId));
    assertUnderCap(settings, await aiHubRepo.spendThisMonthMicro(tx, actor.orgId));
    const key = await openKey(tx, actor.orgId, provider, deps);
    if (!key) throw refuse(`ai hub: the ${provider} key could not be opened`, 'The stored key cannot be opened with the server’s key (the server key may have changed). Remove the key and type it again.');
    const model = row?.model ?? input.model;
    return { provider, model, price: priceOf(row ?? bareRow(provider, model), rows), key, settings };
  });

  // 2. the call, through the privacy guard, with no transaction open
  const outcome = await runTestCall(plan.provider, plan.model, plan.key, plan.price, plan.settings.pesosPerUsdHundredths, deps);

  // 3. log it and record the outcome (re-checked: the key may have been removed meanwhile)
  await run(async (tx) => {
    await authorizeHub(tx, actor);
    if (!(await aiHubRepo.getKeyMeta(tx, actor.orgId, plan.provider))) throw gone(`ai hub: ${plan.provider} key removed during the test`, 'key');
    await recordTestRun(tx, actor.orgId, actor.personId, plan.provider, plan.model, outcome);
  });
  return { ok: outcome.ok, toolCalling: outcome.ok && outcome.toolCalling, latencyMs: outcome.latencyMs, note: outcome.note };
}

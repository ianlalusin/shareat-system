/**
 * T-807 - when a provider's list is read: after a 404, once a week after an answered call, and from "Check now". No timer on the server.
 * Nothing here may break or refuse a question: the two automatic paths swallow every error after a log line with no key, body or prompt.
 */
import type { Actor } from '@shareat/auth';
import { aiHubRepo } from '@shareat/db';
import { AiProviderError, PROVIDER_LABEL, errorCode, fetchHttpClient, listProviderModels, type AiProvider } from '@shareat/ai';
import { logger } from '@shareat/core/logger';
import { openKey, failureSentence } from './engine';
import { refreshProviderModels } from './refresh';
import { replaceRetiredModel, type Swap } from './replace';
import { authorizeHub, requireMasterKey, type HubDeps, type TxRunner } from './shared';

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;

interface Checked {
  found: number;
  swaps: Swap[];
  /** Null when the list was read; otherwise why it was not. */
  failed: string | null;
}

/** Reads one provider's list, stores what it says and replaces its retired active models. `minAgeMs` null means no limit ("Check now"). Null when it is not its turn. */
async function checkProvider(run: TxRunner, orgId: string, provider: AiProvider, minAgeMs: number | null, deps: HubDeps): Promise<Checked | null> {
  // the claim comes first, so two questions at once read once; it is kept when the read fails
  const key = await run(async (tx) => {
    const meta = (await aiHubRepo.listKeys(tx, orgId)).find((k) => k.provider === provider);
    if (!meta) return null;
    const seen = meta.modelsCheckedAt;
    if (minAgeMs !== null && seen && Date.now() - seen.getTime() < minAgeMs) return null;
    if (!(await aiHubRepo.claimModelsCheck(tx, orgId, provider, seen, new Date()))) return null;
    return openKey(tx, orgId, provider, deps);
  });
  if (!key) return null;

  let list: Awaited<ReturnType<typeof listProviderModels>>;
  try {
    list = await listProviderModels(provider, key, deps.http ?? fetchHttpClient);
  } catch (e) {
    const err = e instanceof AiProviderError ? e : new AiProviderError('bad_response');
    logger.warn({ provider, error: errorCode(err) }, 'ai hub: a model list could not be read');
    return { found: 0, swaps: [], failed: failureSentence(err.kind) };
  }
  if (!list.complete) return { found: 0, swaps: [], failed: 'The provider sent an empty or partial list, so nothing was changed.' };

  const { found } = await run((tx) => refreshProviderModels(tx, orgId, provider, list));
  const retired = await run(async (tx) => (await aiHubRepo.listActiveModels(tx, orgId)).filter((m) => m.provider === provider && m.retiredAt).map((m) => m.model));
  const swaps: Swap[] = [];
  for (const model of retired) {
    // a Test that cannot run (the cap is reached) leaves the old model in place; the card says so, and the rest of the check stands
    try {
      const swap = await replaceRetiredModel(run, orgId, provider, model, deps);
      if (swap) swaps.push(swap);
    } catch (e) {
      logger.warn({ provider, error: e instanceof Error ? e.name : 'unknown' }, 'ai hub: a retired model was not replaced');
    }
  }
  return { found: found.length, swaps, failed: null };
}

/** An automatic path: never throws. The log line carries the error's name only (a driver error's message holds the query and its parameters). */
async function quietly(run: TxRunner, orgId: string, provider: AiProvider, minAgeMs: number, deps: HubDeps): Promise<Checked | null> {
  try {
    return await checkProvider(run, orgId, provider, minAgeMs, deps);
  } catch (e) {
    logger.warn({ provider, error: e instanceof Error ? e.name : 'unknown' }, 'ai hub: looking for new models failed');
    return null;
  }
}

/** A model answered 404: read its provider's list (at most once an hour) and replace it if it is retired there. True when something was swapped. */
export async function checkAfterNotFound(run: TxRunner, orgId: string, providers: readonly AiProvider[], deps: HubDeps): Promise<boolean> {
  let swapped = false;
  for (const provider of new Set(providers)) {
    const r = await quietly(run, orgId, provider, HOUR_MS, deps);
    if (r && r.swaps.length > 0) swapped = true;
  }
  return swapped;
}

/** After an answered question: the first provider whose list was not read for 7 days, one per call. */
export async function checkWeekly(run: TxRunner, orgId: string, deps: HubDeps): Promise<void> {
  try {
    const due = await run(async (tx) => (await aiHubRepo.listKeys(tx, orgId)).find((k) => !k.modelsCheckedAt || Date.now() - k.modelsCheckedAt.getTime() > WEEK_MS));
    if (due) await quietly(run, orgId, due.provider, WEEK_MS, deps);
  } catch (e) {
    logger.warn({ error: e instanceof Error ? e.name : 'unknown' }, 'ai hub: the weekly look for new models failed');
  }
}

export interface CheckNowResult {
  found: number;
  swaps: Swap[];
  failed: { provider: string; reason: string }[];
}

/** "Check now" on the AI hub: every provider with a key, no hourly limit. */
export async function checkModelsNow(run: TxRunner, actor: Actor, deps: HubDeps = {}): Promise<CheckNowResult> {
  const providers = await run(async (tx) => {
    await authorizeHub(tx, actor);
    requireMasterKey(deps);
    return (await aiHubRepo.listKeys(tx, actor.orgId)).map((k) => k.provider);
  });
  const out: CheckNowResult = { found: 0, swaps: [], failed: [] };
  for (const provider of providers) {
    const r = await checkProvider(run, actor.orgId, provider, null, deps);
    if (!r) {
      out.failed.push({ provider: PROVIDER_LABEL[provider], reason: 'It is being checked right now, or its key could not be opened.' });
      continue;
    }
    out.found += r.found;
    out.swaps.push(...r.swaps);
    if (r.failed) out.failed.push({ provider: PROVIDER_LABEL[provider], reason: r.failed });
  }
  return out;
}

/**
 * T-807 - replaces a retired model with the newest one of its kind, only after that one passes the Test and calls the tool.
 * ⛔ INTERNAL and with no `authorize`: it is not exported from the package, so no screen or feature can reach it. Only `check.ts` calls `replaceRetiredModel`.
 */
import { aiHubRepo, auditLogRepo, socialRepo, type Tx } from '@shareat/db';
import { catalogueModel, type AiProvider } from '@shareat/ai';
import { assertUnderCap, openKey } from './engine';
import { priceOf } from './price';
import { settingsOrDefaults, type HubDeps, type TxRunner } from './shared';
import { logTestRun, callTestModel } from './test-run';

const GOOGLE_ALWAYS_NEWEST = 'gemini-flash-latest';

export interface Swap {
  from: string;
  to: string;
}

type Row = Awaited<ReturnType<typeof aiHubRepo.listModels>>[number];

export const storedLabel = (r: { provider: string; model: string; label: string | null }): string => catalogueModel(r.provider, r.model)?.label ?? r.label ?? r.model;

const familyOf = (r: Row): string | null => r.family ?? catalogueModel(r.provider, r.model)?.family ?? null;

/** The model that would take a retired one's place: Google's always-newest alias, else the newest of the same family. Null when there is none. */
export function pickReplacement(rows: readonly Row[], old: Row): Row | null {
  const usable = rows.filter((r) => r.provider === old.provider && r.model !== old.model && !r.retiredAt);
  if (old.provider === 'google') return usable.find((r) => r.model === GOOGLE_ALWAYS_NEWEST) ?? null;
  const family = familyOf(old);
  if (!family) return null;
  const same = usable.filter((r) => familyOf(r) === family);
  return same.sort((a, b) => (b.releasedAt?.getTime() ?? 0) - (a.releasedAt?.getTime() ?? 0) || b.model.localeCompare(a.model))[0] ?? null;
}

/** Why a retired model that is still on was not replaced, in words for the screen. */
export function whyNotReplaced(rows: readonly Row[], old: Row, autoReplace: boolean): string {
  if (!autoReplace) return 'Replacing retired models is switched off, so this one stays until you switch on another.';
  const pick = pickReplacement(rows, old);
  if (!pick) return 'The provider has no newer model of the same kind on its list.';
  if (pick.lastTestOk === false) return `${storedLabel(pick)} failed its test: ${pick.lastTestNote ?? 'no reason was given.'}`;
  if (pick.lastTestOk === true && pick.toolCalling === false) return `${storedLabel(pick)} did not call the test tool, so it cannot take this one's place.`;
  return `${storedLabel(pick)} has not been tried yet. Press Check now.`;
}

export async function replaceRetiredModel(run: TxRunner, orgId: string, provider: AiProvider, model: string, deps: HubDeps): Promise<Swap | null> {
  const plan = await run(async (tx) => {
    const settings = settingsOrDefaults(await aiHubRepo.getSettings(tx, orgId));
    if (!settings.autoReplace || !settings.enabled) return null;
    const rows = await aiHubRepo.listModels(tx, orgId);
    const old = rows.find((r) => r.provider === provider && r.model === model);
    if (!old?.active || !old.retiredAt) return null;
    const pick = pickReplacement(rows, old);
    if (!pick) return null;
    if (pick.active) return { pick, settings, key: null, price: null };
    assertUnderCap(settings, await aiHubRepo.spendThisMonthMicro(tx, orgId));
    const key = await openKey(tx, orgId, provider, deps);
    if (!key) return null;
    return { pick, settings, key, price: priceOf({ ...pick, replacesModel: old.model }, rows) };
  });
  if (!plan) return null;

  if (plan.key && plan.price) {
    const outcome = await callTestModel(provider, plan.pick.model, plan.key, plan.price, plan.settings.pesosPerUsdHundredths, deps);
    // two transactions: the call was paid for, so its row stays whatever happened to the key or the model meanwhile
    await run((tx) => logTestRun(tx, orgId, null, provider, plan.pick.model, outcome));
    await run((tx) => aiHubRepo.recordTestIfStored(tx, { orgId, provider, model: plan.pick.model, ok: outcome.ok, toolCalling: outcome.toolCalling, latencyMs: outcome.latencyMs, note: outcome.note }));
    if (!outcome.ok || !outcome.toolCalling) return null;
  }

  return run(async (tx) => {
    await aiHubRepo.lockOrgAiCap(tx, orgId);
    const settings = settingsOrDefaults(await aiHubRepo.getSettings(tx, orgId));
    if (!settings.autoReplace || !settings.enabled) return null;
    const rows = await aiHubRepo.listModels(tx, orgId);
    const old = rows.find((r) => r.provider === provider && r.model === model);
    const next = rows.find((r) => r.provider === provider && r.model === plan.pick.model);
    if (!old?.active || !old.retiredAt || !next || next.retiredAt) return null;
    // on at the start means it was not tested in this run: switched off since, it stays off
    if (plan.pick.active && !next.active) return null;
    return swap(tx, orgId, old, next);
  });
}

async function swap(tx: Tx, orgId: string, old: Row, next: Row): Promise<Swap | null> {
  const provider = old.provider as AiProvider;
  const place = old.priority ?? 1;
  await aiHubRepo.setActive(tx, orgId, provider, old.model, false, null);
  if (!next.active) {
    await aiHubRepo.setActive(tx, orgId, provider, next.model, true, place);
    await aiHubRepo.markReplacement(tx, orgId, provider, next.model, old.model);
  }
  for (const [i, m] of (await aiHubRepo.listActiveModels(tx, orgId)).entries()) {
    if (m.priority !== i + 1) await aiHubRepo.setPriority(tx, orgId, m.provider, m.model, i + 1);
  }
  await auditLogRepo.append(tx, orgId, {
    actorPersonId: await socialRepo.systemDrafterId(tx, orgId),
    action: 'ai_model.replaced',
    storeId: null,
    entityId: next.id,
    before: { provider, model: old.model, priority: place },
    after: { provider, model: next.model, replaces: old.model },
    source: 'web',
  });
  return { from: storedLabel(old), to: storedLabel(next) };
}

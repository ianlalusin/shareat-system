/**
 * T-807 - stores what a provider's list says. INTERNAL: no `authorize`, so it is not exported from the package; only `check.ts` and `replace.ts` call it.
 *
 * Only a complete read may retire anything (a failed, empty or partial list changes nothing). A stored model missing from the RAW list counts as retired; one the
 * filters drop but the provider still lists counts only when the provider marks it retired.
 */
import { aiHubRepo, type Tx } from '@shareat/db';
import { MODEL_CATALOGUE, catalogueModel, type AiProvider, type ProviderList } from '@shareat/ai';

export interface RefreshResult {
  /** Models found for the first time (not the ones the code already listed). */
  readonly found: string[];
}

export async function refreshProviderModels(tx: Tx, orgId: string, provider: AiProvider, list: ProviderList, now: Date = new Date()): Promise<RefreshResult> {
  const found: string[] = [];
  if (!list.complete) return { found };
  await aiHubRepo.markModelsRead(tx, orgId, provider, now);
  const stored = new Map((await aiHubRepo.listModels(tx, orgId)).filter((m) => m.provider === provider).map((m) => [m.model, m]));
  const raw = new Set(list.rawIds);
  const retiredIds = new Set(list.retiredIds);
  const listed = new Map(list.models.map((m) => [m.model, m]));

  for (const m of list.models) {
    const info = { model: m.model, label: m.label, family: m.family, releasedAt: m.releasedAt };
    if (stored.has(m.model)) {
      await aiHubRepo.updateModelInfo(tx, orgId, provider, info, m.retired);
    } else if (!m.retired) {
      const known = !!catalogueModel(provider, m.model);
      await aiHubRepo.insertFoundModel(tx, orgId, provider, info, known ? null : now);
      if (!known) found.push(m.model);
    }
  }
  for (const model of stored.keys()) {
    if (!listed.has(model)) await aiHubRepo.setModelRetired(tx, orgId, provider, model, !raw.has(model) || retiredIds.has(model));
  }
  // a model only the code knows that the list no longer has: stored as retired, so it is not offered
  for (const c of MODEL_CATALOGUE) {
    if (c.provider !== provider || stored.has(c.model) || raw.has(c.model)) continue;
    await aiHubRepo.insertFoundModel(tx, orgId, provider, { model: c.model, label: c.label, family: c.family ?? null, releasedAt: null }, null);
    await aiHubRepo.setModelRetired(tx, orgId, provider, c.model, true);
  }
  return { found };
}

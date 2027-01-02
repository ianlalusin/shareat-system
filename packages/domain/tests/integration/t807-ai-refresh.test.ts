import { afterAll, describe, expect, it } from 'vitest';
import { asOrg, closeWorld, fixture, KEYS, MASTER, sql } from './t807-ai-world';
import { aiHubRepo } from '@shareat/db';
import type { ProviderList } from '@shareat/ai';
import { saveProviderKey } from '@shareat/domain';
import { refreshProviderModels } from '../../src/ai/refresh';

/** T-807 S3: storing what a provider's list says (docs/tasks/807-ai-model-auto-detect.md). */
afterAll(closeWorld);

const found = (model: string, over: Partial<ProviderList['models'][number]> = {}) => ({ model, label: `Label ${model}`, family: 'luna', releasedAt: new Date('2026-12-01T00:00:00Z'), retired: false, ...over });
const list = (ids: string[], over: Partial<ProviderList> = {}): ProviderList => ({ models: ids.map((i) => found(i)), rawIds: ids, retiredIds: [], complete: true, ...over });
const refresh = (orgId: string, l: ProviderList) => asOrg(orgId, (tx) => refreshProviderModels(tx, orgId, 'openai', l));
const rows = (orgId: string) => sql<{ model: string; label: string | null; family: string | null; active: boolean; passed_at: Date | null; found_at: Date | null; retired_at: Date | null }[]>`
  select model, label, family, active, passed_at, found_at, retired_at from ai_models where org_id = ${orgId} order by model`;
const one = async (orgId: string, model: string) => (await rows(orgId)).find((r) => r.model === model)!;

describe('T-807 S3 storing a list', () => {
  it('a model on the list is stored untested and off, with the list words; one the code already lists is not "new" [kills: a model switched on by itself]', async () => {
    const f = await fixture('new', ['openai']);
    const r = await refresh(f.orgId, list(['gpt-6-luna', 'gpt-7-sol']));
    expect(r.found).toEqual(['gpt-7-sol']);
    expect(await one(f.orgId, 'gpt-7-sol')).toMatchObject({ label: 'Label gpt-7-sol', family: 'luna', active: false, passed_at: null, retired_at: null });
    expect((await one(f.orgId, 'gpt-7-sol')).found_at).not.toBeNull();
    expect((await one(f.orgId, 'gpt-6-luna')).found_at).toBeNull();
    expect((await refresh(f.orgId, list(['gpt-6-luna', 'gpt-7-sol']))).found).toEqual([]);
  });

  it('a stored model gone from the raw list is retired, and un-retired when it returns; one only the filters drop is not [kills: a preview or an odd name retiring]', async () => {
    const f = await fixture('retire', ['openai']);
    await refresh(f.orgId, list(['gpt-7-sol', 'gpt-7-luna', 'gpt-7-terra']));
    // sol is gone; luna is still listed but filtered out; terra is listed and shut down
    await refresh(f.orgId, list([], { models: [found('gpt-7-terra', { retired: true })], rawIds: ['gpt-7-luna', 'gpt-7-terra'] }));
    expect((await one(f.orgId, 'gpt-7-sol')).retired_at).not.toBeNull();
    expect((await one(f.orgId, 'gpt-7-luna')).retired_at).toBeNull();
    expect((await one(f.orgId, 'gpt-7-terra')).retired_at).not.toBeNull();
    await refresh(f.orgId, list(['gpt-7-sol', 'gpt-7-luna', 'gpt-7-terra']));
    for (const m of ['gpt-7-sol', 'gpt-7-terra']) expect((await one(f.orgId, m)).retired_at, m).toBeNull();
  });

  it('a partial list changes nothing; a retired model never stored is not added [kills: retiring what is only on the next page]', async () => {
    const f = await fixture('partial', ['openai']);
    await refresh(f.orgId, list(['gpt-7-sol']));
    await refresh(f.orgId, list(['gpt-7-terra'], { complete: false }));
    const stored = async () => (await rows(f.orgId)).filter((r) => r.model !== 'gpt-6-luna');
    expect((await stored()).map((r) => [r.model, r.retired_at])).toEqual([['gpt-7-sol', null]]);
    await refresh(f.orgId, list([], { models: [found('gpt-5-sol', { retired: true })], rawIds: ['gpt-5-sol', 'gpt-7-sol'] }));
    expect((await stored()).map((r) => r.model)).toEqual(['gpt-7-sol']);
  });

  it('a claim succeeds once for what was seen; replacing a key forgets when the list was read; the database refuses half a price [kills: a new key never checked, a price with no "out"]', async () => {
    const f = await fixture('key', ['openai']);
    const claim = (seen: Date | null) => asOrg(f.orgId, (tx) => aiHubRepo.claimModelsCheck(tx, f.orgId, 'openai', seen, new Date()));
    const checked = async () => (await sql<{ models_checked_at: Date | null }[]>`select models_checked_at from ai_provider_keys where org_id = ${f.orgId}`)[0]!.models_checked_at;
    expect(await claim(null)).toBe(true);
    const seen = await checked();
    expect(seen).not.toBeNull();
    expect(await claim(null)).toBe(false);
    expect(await claim(seen)).toBe(true);
    await asOrg(f.orgId, (tx) => saveProviderKey(tx, f.sup, { provider: 'openai', key: `${KEYS.openai}x` }, MASTER));
    expect(await checked()).toBeNull();
    await refresh(f.orgId, list(['gpt-7-sol']));
    const err = await sql`update ai_models set cents_in = 10 where org_id = ${f.orgId}`.then(() => null, (e: { code?: string }) => e.code);
    expect(err).toBe('23514');
  });
});

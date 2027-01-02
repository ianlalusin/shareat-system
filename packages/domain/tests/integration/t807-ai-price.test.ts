import { afterAll, describe, expect, it } from 'vitest';
import { asOrg, closeWorld, fixture, KEYS, MASTER, runnerFor, sql, type Fx } from './t807-ai-world';
import { AuthorizationError } from '@shareat/auth';
import { aiHubRepo, RefusalError } from '@shareat/db';
import type { HttpClient } from '@shareat/ai';
import { activateAiModel, callAi, getAiHubView, saveModelPrice, testAiModel } from '@shareat/domain';

/** T-807 S4: prices - the walk, the Test and the typed price (docs/tasks/807-ai-model-auto-detect.md). */
afterAll(closeWorld);

const ok: HttpClient = async () => ({ status: 200, body: JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1000, output_tokens: 200 } }) });
const deps = { ...MASTER, http: ok };
const NEW = 'claude-haiku-9';

const store = (f: Fx) => sql`insert into ai_models (org_id, provider, model, label, family) values (${f.orgId}, 'anthropic', ${NEW}, 'Claude Haiku 9', 'haiku')`;
async function on(f: Fx): Promise<void> {
  const r = await testAiModel(runnerFor(f.orgId), f.sup, { provider: 'anthropic', model: NEW }, deps);
  expect(r.ok).toBe(true);
  await asOrg(f.orgId, (tx) => activateAiModel(tx, f.sup, { provider: 'anthropic', model: NEW }));
}
const logged = (orgId: string, code: 'reserved' | 'answered') => sql<{ cost: string }[]>`
  select cost_micro_php::text as cost from ai_calls where org_id = ${orgId} and feature = 'ask_erp' and (error_code is not distinct from ${code === 'reserved' ? 'reserved' : null}) order by created_at`;
const ask = (f: Fx) => callAi(runnerFor(f.orgId), f.manager, { feature: 'ask_erp', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 100 }, deps);
const price = (f: Fx, who: Fx['sup'], priceIn: string, priceOut: string, model = NEW) => asOrg(f.orgId, (tx) => saveModelPrice(tx, who, { provider: 'anthropic', model, priceIn, priceOut }));
const audits = (orgId: string) => sql<{ before: unknown; after: Record<string, unknown> }[]>`select before, after from audit_log where org_id = ${orgId} and action = 'ai_model.price_set'`;

describe('T-807 a model the code does not list', () => {
  it('can be tested and switched on, answers, and is counted at the stand-in, reservation and cost alike [kills: a silently skipped model, a free call]', async () => {
    const f = await fixture('standin');
    await store(f);
    await on(f);
    const r = await ask(f);
    // 1000 in x 1000 + 200 out x 5000 = 2,000,000 cent-tokens x 58.00 / 10,000
    expect(r.costMicroPhp).toBe(1_160_000);
    expect(Number((await logged(f.orgId, 'answered'))[0]!.cost)).toBe(1_160_000);
    // the reservation: at least the 100 output tokens at 5000 cents
    expect(Number((await logged(f.orgId, 'reserved'))[0]!.cost)).toBeGreaterThanOrEqual(290_000);
    const view = await asOrg(f.orgId, (tx) => getAiHubView(tx, f.sup, MASTER));
    expect(view.models.find((m) => m.model === NEW)).toMatchObject({ label: 'Claude Haiku 9', centsPerMillionIn: 1000, centsPerMillionOut: 5000, priceNeeded: true, active: true });
  });

  it('a typed price wins everywhere, and saving the same price again writes nothing [kills: a typed price ignored, an audit row for a no-op]', async () => {
    const f = await fixture('typed');
    await store(f);
    await on(f);
    expect((await price(f, f.sup, '0.10', '0.5')).changed).toBe(true);
    expect((await ask(f)).costMicroPhp).toBe(11_600);
    expect((await price(f, f.sup, '0.1', '0.50')).changed).toBe(false);
    expect(await audits(f.orgId)).toHaveLength(1);
    expect((await audits(f.orgId))[0]!.after).toMatchObject({ provider: 'anthropic', model: NEW, centsIn: 10, centsOut: 50 });
    const view = await asOrg(f.orgId, (tx) => getAiHubView(tx, f.sup, MASTER));
    expect(view.models.find((m) => m.model === NEW)).toMatchObject({ centsPerMillionIn: 10, priceNeeded: false });
  });

  it('the price of a model only the code knows can be typed, and typing its own code price writes nothing [kills: a missing row]', async () => {
    const f = await fixture('listed');
    expect((await price(f, f.sup, '0.10', '0.50', 'claude-haiku-5-5')).changed).toBe(false);
    expect((await price(f, f.sup, '3', '15', 'claude-haiku-5-5')).changed).toBe(true);
    const row = await asOrg(f.orgId, (tx) => aiHubRepo.getModel(tx, f.orgId, 'anthropic', 'claude-haiku-5-5'));
    expect(row).toMatchObject({ centsIn: 300, centsOut: 1500, active: false });
  });

  it('only a super admin types a price; another organisation is never touched; the bounds are 0.01 to 1000 with two decimals [kills: a missing authorize, a zero price]', async () => {
    const f = await fixture('who');
    const other = await fixture('who-other');
    await store(f);
    for (const who of [f.admin, f.manager]) await expect(price(f, who, '1', '2')).rejects.toBeInstanceOf(AuthorizationError);
    for (const [a, b] of [['0', '1'], ['1', '0.001'], ['1001', '1'], ['', '1'], ['-1', '1'], ['1.234', '1']] as const) await expect(price(f, f.sup, a, b), `${a}/${b}`).rejects.toBeInstanceOf(RefusalError);
    await expect(price(f, f.sup, '1', '2', 'claude-made-up')).rejects.toBeInstanceOf(RefusalError);
    await expect(asOrg(f.orgId, (tx) => saveModelPrice(tx, other.sup, { provider: 'anthropic', model: NEW, priceIn: '1', priceOut: '2' }))).rejects.toBeTruthy();
    expect((await sql<{ n: number }[]>`select count(*)::int as n from ai_models where org_id = ${other.orgId}`)[0]!.n).toBe(0);
    expect((await price(f, f.sup, '0.01', '1000')).changed).toBe(true);
    const audit = JSON.stringify(await audits(f.orgId));
    expect(audit).not.toContain(KEYS.anthropic.slice(0, 12));
  });
});

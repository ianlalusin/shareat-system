import { afterAll, describe, expect, it } from 'vitest';
import { asOrg, closeWorld, fixture, MASTER, runnerFor, sql, type Fx } from './t807-ai-world';
import type { HttpClient } from '@shareat/ai';
import { checkModelsNow, getAiHubView } from '@shareat/domain';

/** T-807 follow-up: what "Not in use" shows after a real provider list. Providers are fakes; no network. */
afterAll(closeWorld);

const CLAUDE = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8', 'claude-haiku-4-5-20251001', 'claude-haiku-5-5', 'claude-sonnet-5-5'];
const GEMINI = [
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
  'gemini-4-argon',
  'gemini-4-helium',
  'gemini-flash-latest',
  'gemini-flash-lite-latest',
  'gemini-pro-latest',
  'gemini-omni-1.2-flash',
  'gemini-nano-banana-3',
  'gemini-3.5-transcribe',
  'gemini-2.5-flash',
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-4-neon',
];
const IN_USE = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon'];
const released: Record<string, string> = {
  'claude-opus-5-6': '2026-12-15',
  'claude-sonnet-5-6': '2026-12-15',
  'claude-opus-5-5': '2026-09-01',
  'claude-sonnet-5-5': '2026-09-01',
  'claude-haiku-5-5': '2026-10-01',
  'claude-haiku-4-5-20251001': '2025-10-01',
};

function providers(extra: string[] = []): HttpClient {
  return async (req) => {
    if (req.url.includes('anthropic')) {
      const data = CLAUDE.map((id) => ({ id, display_name: id, line: id.split('-')[1], lifecycle: 'active', created_at: `${released[id] ?? '2026-03-01'}T00:00:00Z` }));
      return { status: 200, body: JSON.stringify({ data, has_more: false }) };
    }
    return { status: 200, body: JSON.stringify({ models: [...GEMINI, ...extra].map((id) => ({ name: `models/${id}`, supportedGenerationMethods: ['generateContent'] })) }) };
  };
}
const check = (f: Fx, http: HttpClient) => checkModelsNow(runnerFor(f.orgId), f.sup, { ...MASTER, http, background: () => undefined });
const view = (f: Fx) => asOrg(f.orgId, (tx) => getAiHubView(tx, f.sup, MASTER));
const idle = async (f: Fx) => (await view(f)).models.filter((m) => !m.active && m.hasKey && !m.retired);

describe('T-807 a tidy "Not in use"', () => {
  it('after the first read: the two newest Claude models and the three -latest ones, none marked New [kills: 31 models listed]', async () => {
    const f = await fixture('tidy', ['anthropic', 'google']);
    await sql`insert into ai_models (org_id, provider, model, last_test_ok) values (${f.orgId}, 'google', 'gemini-2.5-flash', true)`;
    expect((await view(f)).olderHidden).toBe(true);
    await check(f, providers());
    let place = 1;
    for (const m of IN_USE) await sql`update ai_models set active = true, priority = ${place++}, passed_at = now(), last_test_ok = true where org_id = ${f.orgId} and model = ${m}`;
    const shown = await idle(f);
    expect(shown.map((m) => m.model).sort()).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6', 'gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest']);
    expect(shown.filter((m) => m.isNew)).toEqual([]);
    expect((await view(f)).olderHidden).toBe(true);

    await check(f, providers(['gemini-5-xenon']));
    expect((await idle(f)).filter((m) => m.isNew).map((m) => m.model)).toEqual(['gemini-5-xenon']);
  });

  it('nothing left out, nothing said [kills: the line on every screen]', async () => {
    const f = await fixture('tidy-none', ['anthropic']);
    expect((await view(f)).olderHidden).toBe(false);
  });
});

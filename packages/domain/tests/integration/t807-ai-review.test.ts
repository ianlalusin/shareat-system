import { afterAll, describe, expect, it } from 'vitest';
import { asOrg, closeWorld, fixture, MASTER, runnerFor, sql, type Fx } from './t807-ai-world';
import type { HttpClient } from '@shareat/ai';
import {
  activateAiModel,
  callAi,
  checkModelsNow,
  deactivateAiModel,
  getAiHubView,
  moveAiModel,
  removeProviderKey,
  saveAiSettings,
  setAiModelOrder,
  testAiModel,
  type TxRunner,
} from '@shareat/domain';
import { replaceRetiredModel } from '../../src/ai/replace';

/** T-807 review fixes (docs/tasks/807-ai-model-auto-detect.md). Providers are fakes; no network. */
afterAll(closeWorld);

const OLD = 'claude-haiku-5-5';
const NEW = 'claude-haiku-6';
const OTHER = 'claude-sonnet-5-5';

const entry = (id: string) => ({ id, display_name: `Label ${id}`, line: id.includes('sonnet') ? 'sonnet' : 'haiku', lifecycle: 'active', created_at: id === OLD ? '2026-01-01T00:00:00Z' : '2026-12-01T00:00:00Z' });

interface Net {
  http: HttpClient;
  ids: string[];
  lists: number;
  listStatus: number;
  /** A list read waits for this. */
  gate: Promise<void> | null;
  status: Map<string, number>;
  onAsk: ((model: string) => Promise<void>) | null;
  pending: Promise<void>[];
}

function net(): Net {
  const n: Net = { ids: [OLD, OTHER], lists: 0, listStatus: 200, gate: null, status: new Map(), onAsk: null, pending: [], http: async () => ({ status: 500, body: '' }) };
  n.http = async (req) => {
    if (req.method === 'GET') {
      n.lists += 1;
      await n.gate;
      return { status: n.listStatus, body: JSON.stringify({ data: n.ids.map(entry), has_more: false }) };
    }
    const model = (JSON.parse(req.body) as { model: string }).model;
    await n.onAsk?.(model);
    const status = n.status.get(model) ?? 200;
    if (status !== 200) return { status, body: '{}' };
    const tool = req.body.includes('"ping"');
    return { status: 200, body: JSON.stringify({ content: [{ type: 'text', text: 'ok' }, ...(tool ? [{ type: 'tool_use', id: 't', name: 'ping', input: { value: 'ok' } }] : [])], usage: { input_tokens: 10, output_tokens: 5 } }) };
  };
  return n;
}
const deps = (n: Net) => ({ ...MASTER, http: n.http, background: (work: Promise<void>) => void n.pending.push(work) });

const who = (model: string) => ({ provider: 'anthropic', model });
async function on(f: Fx, n: Net, model: string): Promise<void> {
  expect((await testAiModel(runnerFor(f.orgId), f.sup, who(model), deps(n))).ok).toBe(true);
  await asOrg(f.orgId, (tx) => activateAiModel(tx, f.sup, who(model)));
}
async function ready(tag: string, n: Net, extra: string[] = []): Promise<Fx> {
  const f = await fixture(tag);
  for (const m of [OLD, ...extra]) await on(f, n, m);
  await checkedAgo(f, '2 hours');
  return f;
}
const checkedAgo = (f: Fx, ago: string) => sql`update ai_provider_keys set models_checked_at = now() - ${ago}::interval where org_id = ${f.orgId}`;
const check = (f: Fx, n: Net) => checkModelsNow(runnerFor(f.orgId), f.sup, deps(n));
const ask = (f: Fx, n: Net) => callAi(runnerFor(f.orgId), f.manager, { feature: 'ask_erp', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 100 }, deps(n));
const active = async (orgId: string) => (await sql<{ model: string }[]>`select model from ai_models where org_id = ${orgId} and active order by priority`).map((r) => r.model);
const rowsOf = async (orgId: string, model: string) => (await sql<{ n: number }[]>`select count(*)::int as n from ai_models where org_id = ${orgId} and model = ${model}`)[0]!.n;
const testCalls = async (orgId: string, model: string) => (await sql<{ n: number }[]>`select count(*)::int as n from ai_calls where org_id = ${orgId} and model = ${model} and feature = 'hub.test'`)[0]!.n;
const view = (f: Fx) => asOrg(f.orgId, (tx) => getAiHubView(tx, f.sup, MASTER));
const offered = async (f: Fx) => (await view(f)).models.filter((m) => !m.active && m.hasKey && !m.retired).map((m) => m.model);
const within = <T,>(p: Promise<T>, ms = 3000): Promise<T | 'still waiting'> => Promise.race([p, new Promise<'still waiting'>((r) => setTimeout(() => r('still waiting'), ms))]);
function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}

describe('T-807 a model no longer offered', () => {
  it('is not offered or testable without a stored row; switched on it shows at its real price, off it is left out [kills: the stand-in on a known model]', async () => {
    const f = await fixture('dropped', ['openai']);
    expect(await offered(f)).toEqual(['gpt-6-luna']);
    await expect(testAiModel(runnerFor(f.orgId), f.sup, { provider: 'openai', model: 'gpt-4.1' }, deps(net()))).rejects.toMatchObject({ userMessage: expect.stringContaining('not on the list') });
    await sql`insert into ai_models (org_id, provider, model) values (${f.orgId}, 'openai', 'gpt-4.1')`;
    expect((await view(f)).models.filter((x) => x.model === 'gpt-4.1')).toEqual([]);
    await sql`update ai_models set active = true, priority = 1, passed_at = now() where org_id = ${f.orgId} and model = 'gpt-4.1'`;
    const found = (await view(f)).models.filter((x) => x.model === 'gpt-4.1');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ label: 'GPT-4.1 (stronger)', centsPerMillionIn: 200, centsPerMillionOut: 800, priceNeeded: false });
  });

  it('14 January: gpt-4o-mini is on, the list marks it shut down, gpt-6-luna passes its Test and takes its place at its own price [kills: a dead model kept]', async () => {
    const f = await fixture('jan14', ['openai']);
    await sql`insert into ai_models (org_id, provider, model, active, priority, passed_at, last_test_ok, tool_calling) values (${f.orgId}, 'openai', 'gpt-4o-mini', true, 1, now(), true, true)`;
    const http: HttpClient = async (req) => {
      if (req.method === 'GET') return { status: 200, body: JSON.stringify({ data: [{ id: 'gpt-4o-mini', shutdown_date: '2026-01-14' }, { id: 'gpt-6-luna', created: 1_795_000_000 }] }) };
      const tool = req.body.includes('"ping"') ? [{ id: 't', function: { name: 'ping', arguments: '{"value":"ok"}' } }] : [];
      return { status: 200, body: JSON.stringify({ choices: [{ message: { content: 'ok', tool_calls: tool } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) };
    };
    const d = { ...MASTER, http, background: () => undefined };
    const r = await checkModelsNow(runnerFor(f.orgId), f.sup, d);
    expect(r.swaps).toEqual([{ from: 'GPT-4o mini (lowest cost)', to: 'GPT-6 Luna (lowest cost)' }]);
    expect(await active(f.orgId)).toEqual(['gpt-6-luna']);
    expect((await view(f)).models.find((m) => m.model === 'gpt-6-luna')).toMatchObject({ centsPerMillionIn: 10, centsPerMillionOut: 50, priceNeeded: false });
    const a = await callAi(runnerFor(f.orgId), f.manager, { feature: 'ask_erp', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 100 }, d);
    expect(a).toMatchObject({ model: 'gpt-6-luna', costMicroPhp: 203 });
  });
});

describe('T-807 an answer is not held back', () => {
  it('by the weekly look [kills: a question waiting on a model list]', async () => {
    const n = net();
    const f = await ready('bg-weekly', n);
    await checkedAgo(f, '8 days');
    const g = gate();
    n.gate = g.promise;
    const got = await within(ask(f, n));
    g.open();
    await Promise.all(n.pending);
    expect(got).toMatchObject({ model: OLD });
    expect(n.lists).toBe(1);
  });

  it('by the look after a 404, when another model answered [kills: a fallback answer waiting on a list and a Test]', async () => {
    const n = net();
    const f = await ready('bg-404', n, [OTHER]);
    n.status.set(OLD, 404);
    n.ids = [NEW, OTHER];
    const g = gate();
    n.gate = g.promise;
    const got = await within(ask(f, n));
    g.open();
    await Promise.all(n.pending);
    expect(got).toMatchObject({ model: OTHER });
    expect(await active(f.orgId)).toEqual([NEW, OTHER]);
  });
});

describe('T-807 the paid Test is always logged', () => {
  it('when the key is removed, or the model row goes, while it runs [kills: a paid call outside the cap]', async () => {
    for (const gone of ['key', 'row'] as const) {
      const n = net();
      const f = await ready(`gone-${gone}`, n);
      n.ids = [NEW];
      n.onAsk = async (model) => {
        if (model !== NEW) return;
        if (gone === 'key') await asOrg(f.orgId, (tx) => removeProviderKey(tx, f.sup, { provider: 'anthropic' }));
        else await sql`delete from ai_models where org_id = ${f.orgId} and model = ${NEW}`;
      };
      expect((await check(f, n)).swaps, gone).toEqual([]);
      expect(await testCalls(f.orgId, NEW), gone).toBe(1);
      expect(await rowsOf(f.orgId, NEW), gone).toBe(0);
    }
  });
});

describe('T-807 switching on and swapping', () => {
  it('a retired model cannot be switched on [kills: a dead model put back]', async () => {
    const f = await fixture('retired-on');
    await sql`insert into ai_models (org_id, provider, model, passed_at, last_test_ok, retired_at) values (${f.orgId}, 'anthropic', ${OLD}, now(), true, now())`;
    await expect(asOrg(f.orgId, (tx) => activateAiModel(tx, f.sup, who(OLD)))).rejects.toMatchObject({ userMessage: expect.stringContaining('retired') });
    expect(await active(f.orgId)).toEqual([]);
  });

  it('no swap when replacing or AI is switched off while the Test runs [kills: a swap after being told not to]', async () => {
    for (const off of ['auto', 'ai'] as const) {
      const n = net();
      const f = await ready(`off-${off}`, n);
      n.ids = [NEW];
      n.onAsk = async (model) => {
        if (model !== NEW) return;
        const s = { enabled: off === 'ai' ? '0' : '1', autoReplace: off === 'auto' ? '0' : '1', monthlyCapPesos: '1000', dailyLimitPerPerson: '30', pesosPerUsd: '58', warnAtPercent: '80' };
        await asOrg(f.orgId, (tx) => saveAiSettings(tx, f.sup, s));
      };
      expect((await check(f, n)).swaps, off).toEqual([]);
      expect(await active(f.orgId), off).toEqual([OLD]);
    }
  });

  it('a pick that was on at the start and is not any more is not switched on untested [kills: a swap with no Test]', async () => {
    const n = net();
    n.ids = [OLD, NEW];
    const f = await ready('was-on', n);
    await check(f, n);
    await on(f, n, NEW);
    await sql`update ai_models set retired_at = now() where org_id = ${f.orgId} and model = ${OLD}`;
    let calls = 0;
    const run: TxRunner = async (fn) => {
      const out = await runnerFor(f.orgId)(fn);
      if (++calls === 1) await asOrg(f.orgId, (tx) => deactivateAiModel(tx, f.sup, who(NEW)));
      return out;
    };
    expect(await replaceRetiredModel(run, f.orgId, 'anthropic', OLD, deps(n))).toBeNull();
    expect(await active(f.orgId)).toEqual([OLD]);
  });

  it('switch on, switch off and both reorders wait for the lock a swap holds [kills: a swap and a click writing over each other]', async () => {
    const n = net();
    const f = await ready('lock', n, [OTHER]);
    const writes: [string, () => Promise<unknown>][] = [
      ['off', () => asOrg(f.orgId, (tx) => deactivateAiModel(tx, f.sup, who(OTHER)))],
      ['on', () => asOrg(f.orgId, (tx) => activateAiModel(tx, f.sup, who(OTHER)))],
      ['move', () => asOrg(f.orgId, (tx) => moveAiModel(tx, f.sup, { ...who(OTHER), direction: 'up' }))],
      ['order', () => asOrg(f.orgId, (tx) => setAiModelOrder(tx, f.sup, { order: [`anthropic/${OLD}`, `anthropic/${OTHER}`] }))],
    ];
    for (const [name, write] of writes) {
      const held = gate();
      const taken = gate();
      const holder = sql.begin(async (t) => {
        await t`select pg_advisory_xact_lock(hashtextextended(${`${f.orgId}:ai_cap`}, 0))`;
        taken.open();
        await held.promise;
      });
      await taken.promise;
      const pending = write();
      const early = await within(pending.then(() => 'done'), 500);
      held.open();
      await Promise.all([holder, pending]);
      expect(early, name).toBe('still waiting');
    }
  });
});

describe('T-807 what "Last checked" and "Not in use" say', () => {
  it('"Last checked" is the last list actually read; a failed read does not move it [kills: a failed check shown as done]', async () => {
    const n = net();
    const f = await ready('read-at', n);
    n.listStatus = 500;
    await check(f, n);
    expect((await view(f)).lastCheckedAt).toBeNull();
    n.listStatus = 200;
    await check(f, n);
    const read = (await view(f)).lastCheckedAt;
    expect(read).not.toBeNull();
    n.listStatus = 500;
    await check(f, n);
    expect((await view(f)).lastCheckedAt).toEqual(read);
  });

  it('a model in code that a complete list no longer has is not offered, and is offered again when it returns [kills: a gone model on offer]', async () => {
    const n = net();
    n.ids = [OLD];
    const f = await fixture('code-gone');
    expect(await offered(f)).toContain(OTHER);
    expect((await check(f, n)).found).toBe(0);
    expect(await offered(f)).toEqual([OLD]);
    n.ids = [OLD, OTHER];
    await check(f, n);
    expect(await offered(f)).toEqual([OLD, OTHER]);
  });
});

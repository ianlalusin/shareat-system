import { afterAll, describe, expect, it, vi } from 'vitest';
import { asOrg, closeWorld, fixture, KEYS, MASTER, runnerFor, sql, type Fx, type P } from './t807-ai-world';
import { AuthorizationError } from '@shareat/auth';
import { aiHubRepo } from '@shareat/db';
import type { HttpClient } from '@shareat/ai';
import { logger } from '@shareat/core/logger';
import { activateAiModel, callAi, checkModelsNow, countAiModelsToCheck, getAiHubView, saveAiSettings, testAiModel } from '@shareat/domain';

/** T-807 S5: replacing a retired model, and when the list is read (docs/tasks/807-ai-model-auto-detect.md). Providers are fakes; no network. */
afterAll(closeWorld);

const OLD = 'claude-haiku-5-5';
const NEW = 'claude-haiku-6';
const NEWER_SONNET = 'claude-sonnet-6';

interface Net {
  http: HttpClient;
  /** Every list read, by provider. */
  lists: P[];
  /** Models asked to answer. */
  asked: string[];
  /** Status a model answers with (200 when unset). */
  status: Map<string, number>;
  /** The reply to a list read: ids (Anthropic entries), a raw body, or a status. */
  ids: string[];
  listStatus: number;
  listBody: string | null;
  callsTool: boolean;
}

const entry = (id: string) => ({ id, display_name: `Label ${id}`, line: id.includes('sonnet') ? 'sonnet' : 'haiku', lifecycle: 'active', created_at: id === OLD ? '2026-01-01T00:00:00Z' : '2026-12-01T00:00:00Z' });

function net(): Net {
  const n: Net = { lists: [], asked: [], status: new Map(), ids: [OLD], listStatus: 200, listBody: null, callsTool: true, http: async () => ({ status: 500, body: '' }) };
  n.http = async (req) => {
    const provider: P = req.url.includes('openai') ? 'openai' : req.url.includes('googleapis') ? 'google' : 'anthropic';
    if (req.method === 'GET') {
      n.lists.push(provider);
      return { status: n.listStatus, body: n.listBody ?? JSON.stringify({ data: n.ids.map(entry), has_more: false }) };
    }
    const model = (JSON.parse(req.body) as { model: string }).model;
    n.asked.push(model);
    const status = n.status.get(model) ?? 200;
    if (status !== 200) return { status, body: JSON.stringify({ error: { message: `no such model, key ${KEYS[provider]}` } }) };
    const tool = n.callsTool && req.body.includes('"ping"');
    return { status: 200, body: JSON.stringify({ content: [{ type: 'text', text: 'ok' }, ...(tool ? [{ type: 'tool_use', id: 't', name: 'ping', input: { value: 'ok' } }] : [])], usage: { input_tokens: 10, output_tokens: 5 } }) };
  };
  return n;
}
const pending: Promise<void>[] = [];
const deps = (n: Net) => ({ ...MASTER, http: n.http, background: (work: Promise<void>) => void pending.push(work) });

/** A world whose only active model is OLD, and whose list was just read (so no weekly check starts). */
async function ready(tag: string, n: Net): Promise<Fx> {
  const f = await fixture(tag);
  expect((await testAiModel(runnerFor(f.orgId), f.sup, { provider: 'anthropic', model: OLD }, deps(n))).ok).toBe(true);
  await asOrg(f.orgId, (tx) => activateAiModel(tx, f.sup, { provider: 'anthropic', model: OLD }));
  await setChecked(f, '2 hours');
  n.asked.length = 0;
  return f;
}
const setChecked = (f: Fx, ago: string) => sql`update ai_provider_keys set models_checked_at = now() - ${ago}::interval where org_id = ${f.orgId}`;
const ask = async (f: Fx, n: Net, over: Partial<Parameters<typeof callAi>[2]> = {}) => {
  try {
    return await callAi(runnerFor(f.orgId), f.manager, { feature: 'ask_erp', messages: [{ role: 'user', content: 'What did we sell?' }], maxOutputTokens: 100, ...over }, deps(n));
  } finally {
    await Promise.all(pending.splice(0));
  }
};
const models = (orgId: string) => sql<{ model: string; active: boolean; priority: number | null; replaces_model: string | null; retired_at: Date | null }[]>`
  select model, active, priority, replaces_model, retired_at from ai_models where org_id = ${orgId} order by model`;
const active = async (orgId: string) => (await models(orgId)).filter((m) => m.active).map((m) => m.model);
const replaced = (orgId: string) => sql<{ before: Record<string, unknown>; after: Record<string, unknown>; actor_person_id: string | null }[]>`
  select before, after, actor_person_id from audit_log where org_id = ${orgId} and action = 'ai_model.replaced'`;

/** OLD answers 404 and the list no longer has it, but a newer Haiku is there. */
function retire(n: Net): void {
  n.status.set(OLD, 404);
  n.ids = [NEW, NEWER_SONNET];
}

describe('T-807 a 404 replaces a retired model', () => {
  it('the newer model of the same family is tested, takes the same place, the old one is off, one audit row, and the SAME question is answered [kills: a dead question, a dearer family chosen]', async () => {
    const n = net();
    const f = await ready('swap', n);
    retire(n);
    const r = await ask(f, n);
    expect(r).toMatchObject({ model: NEW, text: 'ok' });
    expect(n.lists).toEqual(['anthropic']);
    expect(n.asked).toEqual([OLD, NEW, NEW]);
    expect(await active(f.orgId)).toEqual([NEW]);
    expect((await models(f.orgId)).find((m) => m.model === NEW)).toMatchObject({ priority: 1, replaces_model: OLD });
    const audit = await replaced(f.orgId);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.before).toMatchObject({ model: OLD });
    expect(audit[0]!.after).toMatchObject({ model: NEW });
    expect(audit[0]!.actor_person_id).not.toBeNull();
    expect(audit[0]!.actor_person_id).not.toBe(f.manager.personId);
    // counted at three times the old price: 10 x 30 + 5 x 150 cent-tokens
    expect(r.costMicroPhp).toBe(609);
  });

  it('a 400, 401, 402, 429 or 500 never reads a list; a 404 while the list still has the model changes nothing [kills: no credit mistaken for retirement]', async () => {
    for (const status of [400, 401, 402, 403, 429, 500]) {
      const n = net();
      const f = await ready(`st${status}`, n);
      n.status.set(OLD, status);
      await expect(ask(f, n)).rejects.toBeTruthy();
      expect(n.lists, String(status)).toEqual([]);
    }
    const n = net();
    const f = await ready('still-there', n);
    n.status.set(OLD, 404);
    n.ids = [OLD, NEW];
    await expect(ask(f, n)).rejects.toBeTruthy();
    expect(n.lists).toHaveLength(1);
    expect(await active(f.orgId)).toEqual([OLD]);
    expect(await replaced(f.orgId)).toHaveLength(0);
  });

  it('a new model whose Test fails, or which does not call the tool, changes nothing [kills: a model switched on untested]', async () => {
    for (const kind of ['fails', 'no-tool'] as const) {
      const n = net();
      const f = await ready(`test-${kind}`, n);
      retire(n);
      if (kind === 'fails') n.status.set(NEW, 500);
      else n.callsTool = false;
      await expect(ask(f, n)).rejects.toBeTruthy();
      expect(await active(f.orgId), kind).toEqual([OLD]);
      expect(await replaced(f.orgId), kind).toHaveLength(0);
    }
  });

  it('an empty list, a 500, an unreadable one or one with more pages retires nothing [kills: a bad read taking the model away]', async () => {
    const bad: [string, (n: Net) => void][] = [
      ['empty', (n) => (n.ids = [])],
      ['500', (n) => (n.listStatus = 500)],
      ['unreadable', (n) => (n.listBody = '<html>')],
      ['pages', (n) => (n.listBody = JSON.stringify({ data: [entry(NEW)], has_more: true }))],
    ];
    for (const [tag, spoil] of bad) {
      const n = net();
      const f = await ready(`list-${tag}`, n);
      n.status.set(OLD, 404);
      n.ids = [NEW];
      spoil(n);
      await expect(ask(f, n)).rejects.toBeTruthy();
      expect((await models(f.orgId)).find((m) => m.model === OLD)!.retired_at, tag).toBeNull();
      expect(await active(f.orgId), tag).toEqual([OLD]);
    }
  });

  it('the list is read at most once an hour, and the claim is kept when the read fails [kills: a read on every question]', async () => {
    const n = net();
    const f = await ready('hourly', n);
    n.status.set(OLD, 404);
    n.listStatus = 500;
    await expect(ask(f, n)).rejects.toBeTruthy();
    await expect(ask(f, n)).rejects.toBeTruthy();
    expect(n.lists).toHaveLength(1);
  });

  it('auto replace off: nothing is swapped, new models are still found [kills: the switch ignored]', async () => {
    const n = net();
    const f = await ready('off', n);
    await asOrg(f.orgId, (tx) => saveAiSettings(tx, f.sup, { enabled: '1', autoReplace: '0', monthlyCapPesos: '1000', dailyLimitPerPerson: '30', pesosPerUsd: '58', warnAtPercent: '80' }));
    retire(n);
    await expect(ask(f, n)).rejects.toBeTruthy();
    expect(await active(f.orgId)).toEqual([OLD]);
    expect((await models(f.orgId)).map((m) => m.model)).toEqual([OLD, NEW, NEWER_SONNET, 'claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'].sort());
    expect(await replaced(f.orgId)).toHaveLength(0);
  });

  it('two questions at once read the list once and swap once [kills: a double swap]', async () => {
    const n = net();
    const f = await ready('race', n);
    retire(n);
    await Promise.allSettled([ask(f, n), ask(f, n)]);
    expect(n.lists).toHaveLength(1);
    expect(await replaced(f.orgId)).toHaveLength(1);
    expect(await active(f.orgId)).toEqual([NEW]);
  });

  it('a 404 on an automated call still starts a replacement [kills: the Messenger drafter stuck]', async () => {
    const n = net();
    const f = await ready('auto', n);
    retire(n);
    expect((await ask(f, n, { automated: true })).model).toBe(NEW);
  });

  it('no key, list body or prompt reaches a log line, an audit row or an error [kills: a leak in the new paths]', async () => {
    const n = net();
    const f = await ready('leak', n);
    n.status.set(OLD, 404);
    n.listStatus = 500;
    n.listBody = `{"error":"bad ${KEYS.anthropic} SECRETLISTBODY"}`;
    const logged: string[] = [];
    const spies = (['info', 'warn', 'error'] as const).map((k) => vi.spyOn(logger, k).mockImplementation(((...a: unknown[]) => void logged.push(JSON.stringify(a))) as never));
    const err = await ask(f, n).then(() => null, (e: unknown) => e as Error & { userMessage?: string });
    spies.forEach((s) => s.mockRestore());
    const audit = JSON.stringify(await sql`select before, after from audit_log where org_id = ${f.orgId}`);
    const all = `${logged.join()} ${audit} ${err?.message} ${err?.userMessage}`;
    expect(logged.length).toBeGreaterThan(0);
    for (const secret of [KEYS.anthropic.slice(0, 16), 'SECRETLISTBODY', 'What did we sell']) expect(all, secret).not.toContain(secret);
  });
});

describe('T-807 the weekly look', () => {
  it('after an answered call, a list not read for 7 days is read once and its retired model replaced [kills: a retirement nobody notices]', async () => {
    const n = net();
    const f = await ready('weekly', n);
    await setChecked(f, '8 days');
    n.ids = [NEW];
    expect((await ask(f, n)).model).toBe(OLD);
    expect(n.lists).toHaveLength(1);
    expect(await active(f.orgId)).toEqual([NEW]);
    await ask(f, n);
    expect(n.lists).toHaveLength(1);
  });

  it('an automated call or a later step of a tool loop never starts it; a fresh read does not either [kills: a customer message paying for a check]', async () => {
    const n = net();
    const f = await ready('no-weekly', n);
    await setChecked(f, '8 days');
    await ask(f, n, { automated: true });
    await ask(f, n, { continuation: true });
    expect(n.lists).toEqual([]);
    await setChecked(f, '6 days');
    await ask(f, n);
    expect(n.lists).toEqual([]);
  });

  it('a failing check never breaks the question [kills: an error thrown out of the side work]', async () => {
    const n = net();
    const f = await ready('weekly-fail', n);
    await setChecked(f, '8 days');
    n.listStatus = 503;
    expect((await ask(f, n)).text).toBe('ok');
  });
});

describe('T-807 Check now', () => {
  it('reads every provider with a key, with no hourly limit, and says what is new and what was swapped [kills: the button doing nothing]', async () => {
    const n = net();
    const f = await ready('now', n);
    await setChecked(f, '1 minute');
    retire(n);
    const r = await checkModelsNow(runnerFor(f.orgId), f.sup, deps(n));
    expect(r).toMatchObject({ found: 2, failed: [], swaps: [{ from: 'Claude Haiku 5.5 (fast, lowest cost)', to: `Label ${NEW}` }] });
    expect((await checkModelsNow(runnerFor(f.orgId), f.sup, deps(n))).found).toBe(0);
    expect(n.lists).toHaveLength(2);
  });

  it('says which provider could not be checked and why, in plain words [kills: a silent failure]', async () => {
    const n = net();
    const f = await ready('now-fail', n);
    n.listStatus = 401;
    const r = await checkModelsNow(runnerFor(f.orgId), f.sup, deps(n));
    expect(r.failed).toEqual([{ provider: 'Anthropic (Claude)', reason: 'The provider refused the key. Check that it was copied whole and belongs to this provider.' }]);
  });

  it('a manager, and an admin without the capability, are refused before anything is read; another organisation is untouched [kills: a missing authorize]', async () => {
    const n = net();
    const f = await ready('now-who', n);
    const other = await ready('now-other', net());
    retire(n);
    for (const who of [f.manager, f.admin, other.sup]) await expect(checkModelsNow(runnerFor(f.orgId), who, deps(n))).rejects.toBeInstanceOf(AuthorizationError);
    expect(n.lists).toEqual([]);
    await checkModelsNow(runnerFor(f.orgId), f.sup, deps(n));
    expect(await active(other.orgId)).toEqual([OLD]);
    expect(await asOrg(other.orgId, (tx) => aiHubRepo.listModels(tx, other.orgId))).toHaveLength(1);
  });
});

describe('T-807 what the screen and the Home tile are told', () => {
  it('a found model is new, a swap says what it replaced, a retired one still on says why; the tile counts switched-on ones only [kills: a silent screen]', async () => {
    const n = net();
    const f = await ready('view', n);
    const count = (who = f.sup) => asOrg(f.orgId, (tx) => countAiModelsToCheck(tx, who));
    expect(await count()).toBe(0);
    // the first read of a list marks nothing New
    n.ids = [OLD, 'claude-sonnet-4'];
    await checkModelsNow(runnerFor(f.orgId), f.sup, deps(n));
    await setChecked(f, '2 hours');
    retire(n);
    n.status.set(NEW, 500);
    await expect(ask(f, n)).rejects.toBeTruthy();
    let view = await asOrg(f.orgId, (tx) => getAiHubView(tx, f.sup, MASTER));
    const old = view.models.find((m) => m.model === OLD)!;
    expect(old).toMatchObject({ retired: true, active: true });
    expect(old.whyNotReplaced).toContain('failed its test');
    expect(view.models.find((m) => m.model === NEW)).toMatchObject({ isNew: true, active: false, priceNeeded: true });
    expect(view.lastCheckedAt).not.toBeNull();
    expect(await count()).toBe(1);
    for (const who of [f.manager, f.admin]) expect(await count(who)).toBe(0);
    n.status.delete(NEW);
    await checkModelsNow(runnerFor(f.orgId), f.sup, deps(n));
    view = await asOrg(f.orgId, (tx) => getAiHubView(tx, f.sup, MASTER));
    expect(view.models.find((m) => m.model === NEW)).toMatchObject({ active: true, priceNeeded: true, replaced: { label: 'Claude Haiku 5.5 (fast, lowest cost)' } });
    expect(await count()).toBe(1);
  });
});

describe('T-807 replacement edges', () => {
  it('Check now with the cap reached still stores the list, and swaps nothing [kills: the whole check refused because one test could not be paid for]', async () => {
    const n = net();
    const f = await ready('capped', n);
    await asOrg(f.orgId, (tx) => saveAiSettings(tx, f.sup, { enabled: '1', monthlyCapPesos: '0', dailyLimitPerPerson: '30', pesosPerUsd: '58', warnAtPercent: '80' }));
    retire(n);
    const r = await checkModelsNow(runnerFor(f.orgId), f.sup, deps(n));
    expect(r).toMatchObject({ found: 2, swaps: [], failed: [] });
    expect(await active(f.orgId)).toEqual([OLD]);
  });

  it('when the newer model is already on, the retired one is only switched off, with no Test call [kills: a second place for one model]', async () => {
    const n = net();
    const f = await ready('already', n);
    n.ids = [OLD, NEW];
    await checkModelsNow(runnerFor(f.orgId), f.sup, deps(n));
    await testAiModel(runnerFor(f.orgId), f.sup, { provider: 'anthropic', model: NEW }, deps(n));
    await asOrg(f.orgId, (tx) => activateAiModel(tx, f.sup, { provider: 'anthropic', model: NEW }));
    n.asked.length = 0;
    n.ids = [NEW];
    await checkModelsNow(runnerFor(f.orgId), f.sup, deps(n));
    expect(n.asked).toEqual([]);
    expect((await models(f.orgId)).filter((m) => m.active).map((m) => [m.model, m.priority, m.replaces_model])).toEqual([[NEW, 1, null]]);
    expect(await replaced(f.orgId)).toHaveLength(1);
  });
});

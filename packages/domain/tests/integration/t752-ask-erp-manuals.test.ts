import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

/**
 * T-752 - private manuals as an Ask ERP source (`ai_knowledge`), against real Postgres and a FAKE provider (no network). docs: ADR-014 s4.4.
 * EVERY text below is made up. The repository is public: no real manual, no real name, number or pay figure is ever written here.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { aiKnowledgeRepo, closeDb, RefusalError } from '@shareat/db';
import { AuthorizationError, type Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { approveKnowledge, askErp, listKnowledge, retireKnowledge, saveKnowledgeDraft } from '@shareat/domain';
import { buildKit, knowledgeAudiences } from '../../src/ask-erp/tools';
import { MASTER, asOrg, makeWorld, readyHub, runnerFor, scripted, toolTexts, type Scripted, type Turn, type World } from './t641-ask-world';

const sql = postgres(url, { max: 6 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const TODAY = toBusinessDate();
// made-up sentences, one per audience, each with words the others do not share
const EVERYONE = 'Made-up manual: the blue kettle is cleaned on Tuesdays';
const MANAGER = 'Made-up manager manual: the green ladle is counted every Friday';
const OWNER = 'Made-up trainer notes: the answer key for the red quiz is the purple answer';
const Q = { everyone: 'blue kettle cleaned', manager: 'green ladle counted', owner: 'purple answer red quiz' } as const;
type Audience = 'everyone' | 'manager' | 'owner';

async function world(tag: string): Promise<World> {
  const w = await makeWorld(sql, tag);
  await readyHub(w);
  // staff may not use Ask ERP by default: the owner grants it to a person, which is how a staff member reaches the tool layer at all
  await sql`insert into person_grants (person_id, grant_name) values (${w.staff.personId}, 'use_ask_erp')`;
  return w;
}
const dep = (s: Scripted) => ({ masterKey: MASTER, http: s.http });
const call = (tool: string, args: Record<string, unknown> = {}): Turn => ({ calls: [{ tool, args }] });
const say = (text: string): Turn => ({ text });

/** A document made by the owner through the real actions: draft, then (optionally) approved. */
async function mk(w: World, title: string, audience: Audience, body: string, opts: { approve?: boolean; retire?: boolean } = { approve: true }): Promise<string> {
  const { id } = await asOrg(w.orgId, (tx) => saveKnowledgeDraft(tx, w.sup, { title, audience, body }));
  if (opts.approve || opts.retire) await asOrg(w.orgId, (tx) => approveKnowledge(tx, w.sup, { id }));
  if (opts.retire) await asOrg(w.orgId, (tx) => retireKnowledge(tx, w.sup, { id, reason: 'Made-up reason: out of date' }));
  return id;
}
/** The three audiences' documents, approved, plus a draft and a retired one of the owner audience. */
async function stock(w: World, tag: string) {
  const ids = {
    everyone: await mk(w, `Kettle guide ${tag}`, 'everyone', `${EVERYONE}. Rinse it twice.`),
    manager: await mk(w, `Ladle guide ${tag}`, 'manager', `${MANAGER}. Write the count down.`),
    owner: await mk(w, `Trainer notes ${tag}`, 'owner', `${OWNER}. Keep this page private.`),
    draft: await mk(w, `Draft notes ${tag}`, 'everyone', 'Made-up draft: the yellow sponge is in the cupboard', { approve: false }),
    retired: await mk(w, `Old notes ${tag}`, 'everyone', 'Made-up retired page: the orange apron hangs by the door', { approve: false, retire: true }),
  };
  return ids;
}

/** The text of a searchKnowledge tool result for one asker and one query. */
async function searchAs(w: World, who: Actor, query: string): Promise<{ raw: string; sources: { label: string; href?: string }[] }> {
  const kit = await buildKit(runnerFor(w.orgId), who, TODAY);
  const raw = await kit.run({ id: 'x', name: 'searchKnowledge', args: { query } });
  return { raw, sources: kit.sources() };
}
async function refusalOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err instanceof RefusalError || err instanceof AuthorizationError, `expected a refusal, got ${String((err as Error | null)?.message)}`).toBe(true);
  return (err as RefusalError | AuthorizationError).userMessage as string;
}
const dbMessage = (e: unknown): string => {
  const parts: string[] = [];
  for (let x: unknown = e, i = 0; x && typeof x === 'object' && i < 5; x = (x as { cause?: unknown }).cause, i++) parts.push(String((x as { message?: unknown }).message ?? ''));
  return parts.join(' | ');
};

describe('T-752 AUDIT condition 1a: the audience and status filters at the REPO level', () => {
  it('returns approved rows of the audiences asked for, and nothing else; an empty list returns nothing [kills: the audience clause dropped; the status clause dropped]', async () => {
    const w = await world('repo');
    const ids = await stock(w, 'repo');
    const titles = async (audiences: Audience[]) => (await asOrg(w.orgId, (tx) => aiKnowledgeRepo.listApprovedKnowledge(tx, w.orgId, audiences))).map((r) => r.id).sort();
    expect(await titles(['everyone'])).toEqual([ids.everyone]);
    expect(await titles(['everyone', 'manager'])).toEqual([ids.everyone, ids.manager].sort());
    expect(await titles(['everyone', 'manager', 'owner'])).toEqual([ids.everyone, ids.manager, ids.owner].sort());
    expect(await titles([])).toEqual([]);
    // the draft and the retired row (both audience everyone) are in no answer, whatever the audience list
    const all = await titles(['everyone', 'manager', 'owner']);
    expect(all).not.toContain(ids.draft);
    expect(all).not.toContain(ids.retired);
  });

  it("another organisation's documents are never returned, through the real principal (row security)", async () => {
    const w = await world('repo-org');
    await stock(w, 'mine');
    // the OTHER organisation asks for everything under its own principal, naming MY org id: row security still hides mine
    const theirs = await asOrg(w.other.orgId, (tx) => aiKnowledgeRepo.listApprovedKnowledge(tx, w.orgId, ['everyone', 'manager', 'owner']));
    expect(theirs).toEqual([]);
    const theirOwn = await asOrg(w.other.orgId, (tx) => aiKnowledgeRepo.listApprovedKnowledge(tx, w.other.orgId, ['everyone', 'manager', 'owner']));
    expect(theirOwn).toEqual([]);
    // and the screen's list of the other org shows none of mine
    const cannot = await asOrg(w.other.orgId, (tx) => aiKnowledgeRepo.listKnowledgeMeta(tx, w.orgId));
    expect(cannot).toEqual([]);
  });
});

describe('T-752 AUDIT condition 1b: the audience and status filters at the TOOL level', () => {
  it('staff granted use_ask_erp reads the everyone documents only; a manager reads everyone and manager, never owner; the owner reads all three [kills: the audience list in the tool dropped]', async () => {
    const w = await world('tool-aud');
    await stock(w, 'tool');
    const staff = await searchAs(w, w.staff, `${Q.everyone} ${Q.manager} ${Q.owner}`);
    expect(staff.raw).toContain('blue kettle');
    expect(staff.raw).not.toContain('green ladle');
    expect(staff.raw).not.toContain('purple answer');

    const mgr = await searchAs(w, w.manager, `${Q.everyone} ${Q.manager} ${Q.owner}`);
    expect(mgr.raw).toContain('blue kettle');
    expect(mgr.raw).toContain('green ladle');
    expect(mgr.raw).not.toContain('purple answer');
    expect(mgr.raw).not.toContain('answer key');

    const owner = await searchAs(w, w.sup, `${Q.everyone} ${Q.manager} ${Q.owner}`);
    expect(owner.raw).toContain('blue kettle');
    expect(owner.raw).toContain('green ladle');
    expect(owner.raw).toContain('purple answer');
    expect(knowledgeAudiences({ manager: false, owner: false })).toEqual(['everyone']);
    expect(knowledgeAudiences({ manager: true, owner: false })).toEqual(['everyone', 'manager']);
    expect(knowledgeAudiences({ manager: true, owner: true })).toEqual(['everyone', 'manager', 'owner']);
  });

  it('a draft and a retired document are never read, even to the owner [kills: the status clause dropped]', async () => {
    const w = await world('tool-status');
    await stock(w, 'status');
    const r = await searchAs(w, w.sup, 'yellow sponge cupboard orange apron door');
    expect(r.raw).not.toContain('yellow sponge');
    expect(r.raw).not.toContain('orange apron');
    expect(r.sources).toEqual([]);
  });

  it('a manager who holds the manager documents loses them on the NEXT question once the permission is blocked: the audience is never kept in the session', async () => {
    const w = await world('tool-block');
    await stock(w, 'block');
    expect((await searchAs(w, w.manager, Q.manager)).raw).toContain('green ladle');
    await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by) values (${w.orgId}, ${w.manager.personId}, 'view_financial_reports', ${w.storeA}, 'Made-up reason', ${w.sup.personId})`;
    const after = await searchAs(w, w.manager, Q.manager);
    expect(after.raw).not.toContain('green ladle');
  });

  it('an owner whose view_financial_reports is blocked IS still read a private manager document; a plain manager still never gets owner documents [kills: the owner left out of the manager audience]', async () => {
    const w = await world('tool-owner-mgr');
    await stock(w, 'ownmgr');
    // an admin holding the hub grant is an owner by grant; blocking view_financial_reports at both stores takes the manager audience away
    await sql`insert into person_grants (person_id, grant_name) values (${w.admin.personId}, 'manage_ai_hub')`;
    for (const s of [w.storeA, w.storeB]) await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by) values (${w.orgId}, ${w.admin.personId}, 'view_financial_reports', ${s}, 'Made-up reason', ${w.sup.personId})`;
    const owner = await searchAs(w, w.admin, `${Q.manager} ${Q.owner}`);
    expect(owner.raw).toContain('green ladle');
    expect(owner.raw).toContain('purple answer');
    expect(owner.sources.map((s) => s.label)).toContain('Ladle guide ownmgr');
    expect(knowledgeAudiences({ manager: false, owner: true })).toEqual(['everyone', 'manager', 'owner']);
    // a manager who is not an owner: manager documents yes, owner documents never
    const mgr = await searchAs(w, w.manager, `${Q.manager} ${Q.owner}`);
    expect(mgr.raw).toContain('green ladle');
    expect(mgr.raw).not.toContain('purple answer');
  });

  it('a person with a plain admin role but not the hub capability is not the owner audience', async () => {
    const w = await world('tool-admin');
    await stock(w, 'admin');
    const r = await searchAs(w, w.admin, Q.owner);
    expect(r.raw).not.toContain('purple answer');
  });

  it("the tool result for a manager includes the made-up manual sentence and its source title; the source has no link", async () => {
    const w = await world('tool-src');
    await stock(w, 'src');
    const r = await searchAs(w, w.manager, Q.manager);
    const parsed = JSON.parse(r.raw) as { results: { from: string; title: string; text: string }[] };
    const hit = parsed.results.find((x) => x.text.includes('green ladle'));
    expect(hit?.text).toContain(MANAGER);
    expect(hit?.from).toBe('Ladle guide src');
    expect(r.sources).toEqual([{ label: 'Ladle guide src' }]);
  });
});

describe('T-752: the immutability trigger, through the real principal', () => {
  const trigger = async (w: World, run: (tx: Parameters<Parameters<typeof asOrg>[1]>[0]) => Promise<unknown>) => asOrg(w.orgId, run).then(() => null, (e: unknown) => dbMessage(e));

  it('an approved row cannot be edited: not its text, title or audience, not its status backwards; a retired row is final; a draft can be edited [kills: the trigger missing]', async () => {
    const w = await world('trigger');
    const id = await mk(w, 'Trigger doc', 'manager', `${MANAGER} trigger.`);
    const { sql: dsql } = await import('drizzle-orm');
    const body = await trigger(w, (tx) => tx.execute(dsql`update ai_knowledge set body = 'Made-up rewrite' where id = ${id}`));
    expect(body).toMatch(/never edited/);
    expect(await trigger(w, (tx) => tx.execute(dsql`update ai_knowledge set title = 'Made-up rename' where id = ${id}`))).toMatch(/never edited/);
    expect(await trigger(w, (tx) => tx.execute(dsql`update ai_knowledge set audience = 'everyone' where id = ${id}`))).toMatch(/never edited/);
    expect(await trigger(w, (tx) => tx.execute(dsql`update ai_knowledge set status = 'draft', approved_by = null, approved_at = null where id = ${id}`))).toBeTruthy();
    // and the owner role of the database is stopped too: the rule is in the table, not only in the app's grants
    await expect(sql`update ai_knowledge set body = 'Made-up rewrite' where id = ${id}`).rejects.toThrow(/never edited/);
    const [row] = await sql<{ body: string; status: string }[]>`select body, status from ai_knowledge where id = ${id}`;
    expect(row).toEqual({ body: `${MANAGER} trigger.`, status: 'approved' });

    const retired = await mk(w, 'Retired doc', 'manager', 'Made-up retired text', { retire: true });
    expect(await trigger(w, (tx) => tx.execute(dsql`update ai_knowledge set status = 'approved' where id = ${retired}`))).toMatch(/final/);

    const draft = await mk(w, 'Draft doc', 'manager', 'Made-up draft text', { approve: false });
    expect(await trigger(w, (tx) => tx.execute(dsql`update ai_knowledge set body = 'Made-up draft rewritten' where id = ${draft}`))).toBeNull();
    // a draft cannot skip to retired
    expect(await trigger(w, (tx) => tx.execute(dsql`update ai_knowledge set status = 'retired', retired_by = ${w.sup.personId}, retired_at = now() where id = ${draft}`))).toMatch(/draft, approved, retired/);
    // the app role cannot delete a document at all
    expect(await trigger(w, (tx) => tx.execute(dsql`delete from ai_knowledge where id = ${id}`))).toMatch(/permission denied/);
  });

  it('the CHECKs: approved needs an approver and a time, retired needs both too, a body over 100,000 characters is refused', async () => {
    const w = await world('checks');
    const [p] = [w.sup.personId];
    await expect(sql`insert into ai_knowledge (org_id, title, audience, body, status, created_by) values (${w.orgId}, 'T', 'manager', 'x', 'approved', ${p})`).rejects.toThrow(/approved_needs_approver/);
    await expect(sql`insert into ai_knowledge (org_id, title, audience, body, status, created_by, approved_by, approved_at) values (${w.orgId}, 'T', 'manager', 'x', 'retired', ${p}, ${p}, now())`).rejects.toThrow(/retired_needs_retirer/);
    await expect(sql`insert into ai_knowledge (org_id, title, audience, body, created_by) values (${w.orgId}, 'T', 'manager', ${'x'.repeat(100001)}, ${p})`).rejects.toThrow(/body_check/);
    await expect(sql`insert into ai_knowledge (org_id, title, audience, body, created_by) values (${w.orgId}, 'T', 'boss', 'x', ${p})`).rejects.toThrow(/audience_check/);
  });
});

describe('T-752: Replace makes a new draft, and approving it retires the old row in the same transaction', () => {
  it('the old row stays approved (and read) until the draft is approved; then it is retired and the new text is the one read [kills: the retire step dropped]', async () => {
    const w = await world('replace');
    const oldId = await mk(w, 'Kettle guide', 'everyone', `${EVERYONE}. Old rule.`);
    const { id: newId } = await asOrg(w.orgId, (tx) => saveKnowledgeDraft(tx, w.sup, { replacesId: oldId, title: 'Kettle guide v2', audience: 'everyone', body: 'Made-up manual: the blue kettle is cleaned on Wednesdays now' }));
    const [draft] = await sql<{ status: string; replaces_id: string }[]>`select status, replaces_id from ai_knowledge where id = ${newId}`;
    expect(draft).toEqual({ status: 'draft', replaces_id: oldId });
    expect((await searchAs(w, w.staff, Q.everyone)).raw).toContain('Tuesdays');

    // one transaction: approve, then fail: BOTH changes roll back
    await asOrg(w.orgId, async (tx) => {
      await approveKnowledge(tx, w.sup, { id: newId });
      throw new Error('made-up failure after approve');
    }).catch(() => undefined);
    const mid = await sql<{ id: string; status: string }[]>`select id, status from ai_knowledge where id in (${oldId}, ${newId})`;
    expect(Object.fromEntries(mid.map((r) => [r.id, r.status]))).toEqual({ [oldId]: 'approved', [newId]: 'draft' });

    const r = await asOrg(w.orgId, (tx) => approveKnowledge(tx, w.sup, { id: newId }));
    expect(r.retiredId).toBe(oldId);
    const end = await sql<{ id: string; status: string; retired_by: string | null }[]>`select id, status, retired_by from ai_knowledge where id in (${oldId}, ${newId})`;
    expect(Object.fromEntries(end.map((x) => [x.id, x.status]))).toEqual({ [oldId]: 'retired', [newId]: 'approved' });
    expect(end.find((x) => x.id === oldId)?.retired_by).toBe(w.sup.personId);
    const now = (await searchAs(w, w.staff, Q.everyone)).raw;
    expect(now).toContain('Wednesdays');
    expect(now).not.toContain('Tuesdays');
    // only an approved document can be replaced
    expect(await refusalOf(asOrg(w.orgId, (tx) => saveKnowledgeDraft(tx, w.sup, { replacesId: oldId, title: 'x', audience: 'everyone', body: 'x' })))).toMatch(/approved/);
  });

  it('an approved document cannot be edited through the action; a draft can be, all or nothing', async () => {
    const w = await world('edit');
    const approved = await mk(w, 'A', 'manager', 'Made-up approved text');
    expect(await refusalOf(asOrg(w.orgId, (tx) => saveKnowledgeDraft(tx, w.sup, { id: approved, title: 'A2', audience: 'manager', body: 'Made-up new text' })))).toMatch(/Only a draft can be edited/);
    const draft = await mk(w, 'D', 'manager', 'Made-up draft text', { approve: false });
    await asOrg(w.orgId, (tx) => saveKnowledgeDraft(tx, w.sup, { id: draft, title: 'D2', audience: 'owner', body: 'Made-up draft text, edited' }));
    const [row] = await sql<{ title: string; audience: string; body: string }[]>`select title, audience, body from ai_knowledge where id = ${draft}`;
    expect(row).toEqual({ title: 'D2', audience: 'owner', body: 'Made-up draft text, edited' });
    // a refused edit (empty text) changes nothing
    await refusalOf(asOrg(w.orgId, (tx) => saveKnowledgeDraft(tx, w.sup, { id: draft, title: 'D3', audience: 'owner', body: '   ' })));
    const [again] = await sql<{ title: string }[]>`select title from ai_knowledge where id = ${draft}`;
    expect(again?.title).toBe('D2');
  });
});

describe('T-752: every action refuses without manage_ai_hub, and its audit row never holds the text', () => {
  it('staff, a manager and an admin without the hub capability are refused by all four actions [kills: an action with no gate]', async () => {
    const w = await world('gate');
    const id = await mk(w, 'Gate doc', 'manager', 'Made-up gate text');
    const draft = await mk(w, 'Gate draft', 'manager', 'Made-up gate draft', { approve: false });
    for (const [who, label] of [[w.staff, 'staff'], [w.manager, 'manager'], [w.admin, 'admin']] as const) {
      const refused = async (fn: Parameters<typeof asOrg>[1]) => {
        const err = await asOrg(w.orgId, fn).then(() => null, (e: unknown) => e);
        expect(err instanceof AuthorizationError, `${label}: ${String((err as Error | null)?.message)}`).toBe(true);
      };
      await refused((tx) => listKnowledge(tx, who));
      await refused((tx) => saveKnowledgeDraft(tx, who, { title: 'T', audience: 'everyone', body: 'Made-up text' }));
      await refused((tx) => approveKnowledge(tx, who, { id: draft }));
      await refused((tx) => retireKnowledge(tx, who, { id, reason: 'Made-up reason here' }));
    }
    const [row] = await sql<{ status: string }[]>`select status from ai_knowledge where id = ${draft}`;
    expect(row?.status).toBe('draft');
  });

  it('each action writes its audit row with the id, title, audience and size, and NOT the text (a marker in the body is in no audit row)', async () => {
    const w = await world('audit');
    const MARK = 'ZEBRA-MARKER-8841-made-up-body-text';
    const id = await mk(w, 'Audit doc', 'owner', `${MARK} and more made-up words.`, { approve: false });
    await asOrg(w.orgId, (tx) => saveKnowledgeDraft(tx, w.sup, { id, title: 'Audit doc', audience: 'owner', body: `${MARK} and some other made-up words.` }));
    await asOrg(w.orgId, (tx) => approveKnowledge(tx, w.sup, { id }));
    await asOrg(w.orgId, (tx) => retireKnowledge(tx, w.sup, { id, reason: 'Made-up reason: out of date' }));
    const rows = await sql<{ action: string; entity_id: string; j: string }[]>`
      select action, entity_id, row_to_json(a)::text as j from audit_log a where org_id = ${w.orgId} and action like 'ai_knowledge.%' order by occurred_at, id`;
    expect(rows.map((r) => r.action)).toEqual(['ai_knowledge.saved', 'ai_knowledge.saved', 'ai_knowledge.approved', 'ai_knowledge.retired']);
    for (const r of rows) {
      expect(r.entity_id).toBe(id);
      expect(r.j, r.action).not.toContain(MARK);
      expect(r.j, r.action).not.toContain('made-up words');
      expect(r.j, r.action).toContain('Audit doc');
      expect(r.j, r.action).toContain('"audience"');
      expect(r.j, r.action).toContain('"chars"');
    }
  });

  it('a refused save never echoes the text: not in the message, not in the sentence', async () => {
    const w = await world('echo');
    const MARK = 'YAK-MARKER-5530-made-up';
    const tooLong = `${MARK} ${'x'.repeat(100001)}`;
    const err = await asOrg(w.orgId, (tx) => saveKnowledgeDraft(tx, w.sup, { title: 'T', audience: 'everyone', body: tooLong })).then(() => null, (e: unknown) => e as RefusalError);
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).message).not.toContain(MARK);
    expect((err as RefusalError).userMessage).not.toContain(MARK);
    const bad = await asOrg(w.orgId, (tx) => saveKnowledgeDraft(tx, w.sup, { title: 'T', audience: `${MARK}-nobody`, body: 'x' })).then(() => null, (e: unknown) => e as RefusalError);
    expect((bad as RefusalError).userMessage).not.toContain(MARK);
  });
});

describe('T-752: what reaches the provider, and what is kept', () => {
  const MARK = 'QUAIL-MARKER-7712-made-up';
  let spies: { name: string; calls: unknown[][] }[] = [];
  let restore: (() => void)[] = [];
  beforeEach(() => {
    spies = [];
    restore = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      const s = vi.spyOn(console, m).mockImplementation(() => undefined);
      spies.push({ name: `console.${m}`, calls: s.mock.calls });
      restore.push(() => s.mockRestore());
    }
    for (const stream of [process.stdout, process.stderr]) {
      const s = vi.spyOn(stream, 'write').mockImplementation(() => true);
      spies.push({ name: stream === process.stdout ? 'stdout' : 'stderr', calls: s.mock.calls });
      restore.push(() => s.mockRestore());
    }
  });
  afterEach(() => restore.forEach((r) => r()));
  const logged = (): string => JSON.stringify(spies.flatMap((s) => s.calls.map((c) => c.map((x) => (x instanceof Uint8Array ? Buffer.from(x).toString() : x)))));

  it('AUDIT 2: the document text is in no system text and appears only inside a tool result [kills: a document put in the system or user text]', async () => {
    const w = await world('provider');
    await mk(w, 'Marker manual', 'owner', `${MARK} the cobalt dustpan lives under the stairs.`);
    const s = scripted([call('searchKnowledge', { query: 'cobalt dustpan stairs' }), say('The dustpan is under the stairs.')]);
    const answer = await askErp(runnerFor(w.orgId), w.sup, { question: 'Where is the cobalt dustpan?' }, dep(s));
    expect(answer.answer).toContain('dustpan');
    expect(s.count()).toBe(2);
    // the request that asked for the tool: nothing of the document anywhere
    expect(s.seen[0]!.raw).not.toContain(MARK);
    // the request that carried the tool result: the marker is in a tool message and in no other message
    const second = s.seen[1]!;
    expect(second.raw).toContain(MARK);
    for (const m of second.messages) {
      const text = JSON.stringify(m);
      if (m.role === 'tool') expect(text).toContain(MARK);
      else expect(text, `a ${m.role} message`).not.toContain(MARK);
    }
    expect(second.messages.filter((m) => m.role === 'system').every((m) => !JSON.stringify(m).includes('cobalt'))).toBe(true);
    expect(toolTexts(s, 1).some((t) => t.includes(MARK))).toBe(true);
    expect(answer.sources).toEqual([{ label: 'Marker manual' }]);
  });

  it('AUDIT 3: nothing is cached or kept between askers: an owner answered from an owner document, then a staff asker, gets a real provider call and never the owner text', async () => {
    const w = await world('cache');
    await mk(w, 'Owner only', 'owner', `${MARK} the silver whisk is for the owner.`);
    const ownerRun = scripted([call('searchKnowledge', { query: 'silver whisk owner' }), say('Owner answer.')]);
    await askErp(runnerFor(w.orgId), w.sup, { question: 'What is the silver whisk for?' }, dep(ownerRun));
    expect(ownerRun.seen[1]!.raw).toContain(MARK);
    // the same question, word for word, from a staff member: a fresh provider call, whose tool result has no owner text
    const staffRun = scripted([call('searchKnowledge', { query: 'silver whisk owner' }), say('I do not know.')]);
    await askErp(runnerFor(w.orgId), w.staff, { question: 'What is the silver whisk for?' }, dep(staffRun));
    expect(staffRun.count()).toBe(2);
    expect(staffRun.seen.every((r) => !r.raw.includes(MARK))).toBe(true);
    expect(JSON.parse(toolTexts(staffRun, 1)[0]!)).toMatchObject({ results: expect.any(Array) });
  });

  it('AUDIT 3b: ai_calls and every log hold no tool-result text, and the body is in no log line (a marker from a document body is in no row and no line after a question)', async () => {
    const w = await world('logs');
    await mk(w, 'Log manual', 'everyone', `${MARK} the amber funnel is washed by hand.`);
    const s = scripted([call('searchKnowledge', { query: 'amber funnel washed' }), say('By hand.')]);
    await askErp(runnerFor(w.orgId), w.staff, { question: 'How is the amber funnel washed?' }, dep(s));
    expect(s.seen[1]!.raw).toContain(MARK);
    const calls = await sql<{ j: string }[]>`select row_to_json(c)::text as j from ai_calls c where org_id = ${w.orgId}`;
    expect(calls.length).toBeGreaterThan(0);
    for (const r of calls) {
      expect(r.j).not.toContain(MARK);
      expect(r.j).not.toContain('amber funnel');
    }
    const audit = await sql<{ j: string }[]>`select row_to_json(a)::text as j from audit_log a where org_id = ${w.orgId}`;
    for (const r of audit) expect(r.j).not.toContain(MARK);
    expect(logged()).not.toContain(MARK);
    expect(logged()).not.toContain('amber funnel');
  });

  it('the body is in no log line while the owner saves, approves and retires a document', async () => {
    const w = await world('logs2');
    await mk(w, 'Quiet manual', 'manager', `${MARK} the pink towel is folded in thirds.`, { retire: true });
    expect(logged()).not.toContain(MARK);
  });
});

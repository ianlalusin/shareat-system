import { describe, expect, it } from 'vitest';
import { money } from '@shareat/core/money';
import type { Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { refuse } from '../../src/shared/refusal';
import { replayRun, v1ContentHash, wipeReplay, type ReplayPorts } from '../../src/replay/run';
import { CHANGED_IN_V1 } from '../../src/replay/constants';
import type { ReplayKind, ReplayStore, V1Doc } from '../../src/replay/types';

/**
 * T-725 R0: the harness state machine with in-memory ports. No database: the transaction is a copy-and-restore of the fake world, so "one transaction per
 * record" is proved by a record that fails halfway leaving nothing behind.
 */
const ORG = 'org1';
const STORE: ReplayStore = { storeId: 's1', name: 'Lipa', v1StoreId: 'V1S1' };
const ACTOR = { personId: 'replay', orgId: ORG };

interface World {
  links: Map<string, V1ReplayLinkRow>;
  v2: Map<string, { id: string; amount: string }>;
  runs: { id: string; status: string; counts: unknown }[];
  audits: string[];
  nextId: number;
}

function makePorts(docs: V1Doc[], opts: { lastDay?: string | null; land?: ReplayKind['land'] } = {}) {
  const w: World = { links: new Map(), v2: new Map(), runs: [], audits: [], nextId: 1 };
  const key = (kind: string, path: string) => `${kind}|${path}`;
  const kind: ReplayKind = {
    kind: 'sales_day',
    label: 'Sales days',
    order: 10,
    listV1: async (_l, _s, from, to) => docs.filter((d) => d.path.slice(-10) >= from && d.path.slice(-10) <= to),
    v1Amount: (d) => (typeof d.data['totalSales'] === 'number' ? money((d.data['totalSales'] as number).toFixed(2)) : null),
    v1BusinessDate: (d) => d.path.slice(-10),
    land:
      opts.land ??
      (async (_tx, _a, _s, doc) => {
        if (doc.data['bad']) return { refused: 'no v2 home for less' };
        const id = `d${w.nextId++}`;
        w.v2.set(id, { id, amount: (doc.data['totalSales'] as number).toFixed(2) });
        return { v2Table: 'sales_days', v2Id: id };
      }),
    v2Totals: async () => [],
    wipe: async (_tx, _a, link) => {
      if (link.v2Id === 'foreign') return { blocked: 'not made by the replay' };
      w.v2.delete(link.v2Id!);
      return 'wiped';
    },
  };
  const repo = {
    insertRun: async (_tx: Tx, i: { mode: string }) => {
      const id = `run${w.runs.length + 1}`;
      w.runs.push({ id, status: 'running', counts: null });
      void i;
      return { id };
    },
    finishRun: async (_tx: Tx, _o: string, id: string, status: string, counts: unknown) => {
      const r = w.runs.find((x) => x.id === id)!;
      r.status = status;
      r.counts = counts;
    },
    getLink: async (_tx: Tx, _o: string, k: string, p: string) => w.links.get(key(k, p)),
    insertLink: async (_tx: Tx, _o: string, k: string, p: string, f: Record<string, unknown>) => {
      const id = `l${w.links.size + 1}`;
      w.links.set(key(k, p), { id, orgId: ORG, kind: k, v1Path: p, createdAt: new Date(), ...f } as unknown as V1ReplayLinkRow);
      return { id };
    },
    rewriteLink: async (_tx: Tx, _o: string, id: string, f: Record<string, unknown>) => {
      for (const [k, v] of w.links) if (v.id === id) w.links.set(k, { ...v, ...f } as unknown as V1ReplayLinkRow);
    },
    setLinkReason: async (_tx: Tx, _o: string, id: string, reason: string | null) => {
      for (const [k, v] of w.links) if (v.id === id) w.links.set(k, { ...v, reason });
    },
    deleteLink: async (_tx: Tx, _o: string, id: string) => {
      for (const [k, v] of w.links) if (v.id === id) w.links.delete(k);
    },
    listLinks: async (_tx: Tx, _o: string, i: { from?: string; to?: string }) =>
      [...w.links.values()].filter((l) => (!i.from || l.businessDate! >= i.from) && (!i.to || l.businessDate! <= i.to)),
  };
  const ports: ReplayPorts = {
    async inTx(_org, fn) {
      const snap = { links: new Map(w.links), v2: new Map(w.v2), nextId: w.nextId };
      try {
        return await fn({} as Tx);
      } catch (e) {
        w.links = snap.links;
        w.v2 = snap.v2;
        w.nextId = snap.nextId;
        throw e;
      }
    },
    prepare: async () => ({ actor: ACTOR, stores: [STORE] }),
    lastDay: async () => opts.lastDay ?? null,
    repo: repo as unknown as ReplayPorts['repo'],
    auditWipe: async (_t, _o, _op, runId) => {
      w.audits.push(runId);
    },
    lister: { list: async () => [] },
    kinds: { sales_day: kind },
    ctx: {},
  };
  return { w, ports };
}

const doc = (date: string, o: Record<string, unknown> = {}): V1Doc => ({ path: `stores/V1S1/salesDays/${date}`, data: { totalSales: 100, ...o } });
const input = { orgId: ORG, operatorId: 'op', kinds: ['sales_day'], from: '2026-12-01', to: '2026-12-31' };

describe('T-725 harness state machine', () => {
  it('every record ends in exactly one state: landed or refused, and the run says so', async () => {
    const { w, ports } = makePorts([doc('2026-12-01'), doc('2026-12-02', { bad: true }), doc('2026-12-03')]);
    const r = await replayRun(input, ports);
    expect(r.status).toBe('succeeded');
    expect(r.counts).toMatchObject({ seen: 3, landed: 2, refused: 1, errors: 0 });
    const states = [...w.links.values()].map((l) => l.state).sort();
    expect(states).toEqual(['landed', 'landed', 'refused']);
    const refused = [...w.links.values()].find((l) => l.state === 'refused')!;
    expect(refused.reason).toBe('no v2 home for less');
    expect(refused.v2Id).toBeNull();
    expect(w.v2.size).toBe(2);
  });

  it('a domain refusal (RefusalError) becomes a refused link and leaves no half-made document', async () => {
    const { w, ports } = makePorts([doc('2026-12-01')], {
      land: async () => {
        w.v2.set('half', { id: 'half', amount: '1.00' }); // written before the refusal...
        throw refuse('t', 'The day is locked.');
      },
    });
    const r = await replayRun(input, ports);
    expect(r.counts).toMatchObject({ refused: 1, landed: 0, errors: 0 });
    expect(w.v2.size).toBe(0); // ...and rolled back with the record's own transaction
    expect([...w.links.values()][0]).toMatchObject({ state: 'refused', reason: 'The day is locked.' });
  });

  it('an error that is not a refusal writes NO link (so the next run retries), counts as an error and fails the run, and the other records still run', async () => {
    let n = 0;
    const { w, ports } = makePorts([doc('2026-12-01'), doc('2026-12-02')], {
      land: async (_t, _a, _s, d) => {
        if (n++ === 0) throw new Error('connection reset');
        w.v2.set('x', { id: 'x', amount: '1.00' });
        return { v2Table: 'sales_days', v2Id: 'x' };
      },
    });
    const r = await replayRun(input, ports);
    expect(r.status).toBe('failed');
    expect(r.counts).toMatchObject({ errors: 1, landed: 1, refused: 0 });
    expect(w.links.size).toBe(1);
    expect(w.runs[0]!.status).toBe('failed');
  });

  it('is idempotent: a second run lands nothing new, and reports already landed', async () => {
    const { w, ports } = makePorts([doc('2026-12-01'), doc('2026-12-03')]);
    await replayRun(input, ports);
    const r2 = await replayRun(input, ports);
    expect(r2.counts).toMatchObject({ landed: 0, alreadyLanded: 2, refused: 0 });
    expect(w.v2.size).toBe(2);
    expect(w.links.size).toBe(2);
  });

  it('a record changed in v1 after it landed is flagged "changed in v1" and NOT landed again; changing it back clears the flag', async () => {
    const docs = [doc('2026-12-01')];
    const { w, ports } = makePorts(docs);
    await replayRun(input, ports);
    docs[0] = doc('2026-12-01', { totalSales: 250 });
    const r2 = await replayRun(input, ports);
    expect(r2.counts).toMatchObject({ changedInV1: 1, landed: 0, alreadyLanded: 0 });
    expect(w.v2.size).toBe(1);
    expect([...w.links.values()][0]!.reason).toBe(CHANGED_IN_V1);
    docs[0] = doc('2026-12-01');
    const r3 = await replayRun(input, ports);
    expect(r3.counts).toMatchObject({ alreadyLanded: 1, changedInV1: 0 });
    expect([...w.links.values()][0]!.reason).toBeNull();
  });

  it('a refused record is judged again on the next run and can land once v2 changed', async () => {
    let allow = false;
    const { w, ports } = makePorts([doc('2026-12-01')], {
      land: async () => {
        if (!allow) return { refused: 'v2 not ready' };
        w.v2.set('d', { id: 'd', amount: '100.00' });
        return { v2Table: 'sales_days', v2Id: 'd' };
      },
    });
    await replayRun(input, ports);
    expect([...w.links.values()][0]!.state).toBe('refused');
    allow = true;
    const r2 = await replayRun(input, ports);
    expect(r2.counts).toMatchObject({ landed: 1, refused: 0 });
    expect(w.links.size).toBe(1); // rewritten in place, never a second row
    expect([...w.links.values()][0]).toMatchObject({ state: 'landed', v2Id: 'd', reason: null });
  });

  it('per-store cut-off: only dates on or before "Last day on v1" are replayed; a last day before the range replays nothing', async () => {
    const docs = [doc('2026-12-01'), doc('2026-12-10'), doc('2026-12-11')];
    const a = makePorts(docs, { lastDay: '2026-12-10' });
    const r = await replayRun(input, a.ports);
    expect(r.counts.seen).toBe(2);
    expect([...a.w.links.keys()].some((k) => k.endsWith('2026-12-11'))).toBe(false);
    const b = makePorts(docs, { lastDay: '2026-11-30' });
    expect((await replayRun(input, b.ports)).counts.seen).toBe(0);
  });

  it('refuses a bad range, an unknown kind and a range wider than 92 days before touching anything', async () => {
    const { w, ports } = makePorts([]);
    await expect(replayRun({ ...input, from: '2026-12-31', to: '2026-12-01' }, ports)).rejects.toMatchObject({ name: 'RefusalError' });
    await expect(replayRun({ ...input, kinds: ['nope'] }, ports)).rejects.toMatchObject({ name: 'RefusalError' });
    await expect(replayRun({ ...input, from: '2026-01-01', to: '2026-12-31' }, ports)).rejects.toMatchObject({ name: 'RefusalError' });
    expect(w.runs).toHaveLength(0);
  });

  it('the content hash ignores key order and sees any value change', () => {
    expect(v1ContentHash({ a: 1, b: { c: 2, d: 3 } })).toBe(v1ContentHash({ b: { d: 3, c: 2 }, a: 1 }));
    expect(v1ContentHash({ a: 1 })).not.toBe(v1ContentHash({ a: 1.01 }));
  });
});

describe('T-725 wipe', () => {
  const landedLink = (id: string, v2Id: string, date: string): V1ReplayLinkRow =>
    ({ id, orgId: ORG, runId: 'r0', kind: 'sales_day', storeId: 's1', businessDate: date, v1Path: `p${id}`, v1Hash: 'h', state: 'landed', v2Table: 'sales_days', v2Id, reason: null, v1Amount: '1.00', createdAt: new Date() }) as V1ReplayLinkRow;

  it('removes only what a link owns: wipes the replay rows, keeps a row the kind will not withdraw (and its link), clears links of what it removed, writes one audit row', async () => {
    const { w, ports } = makePorts([]);
    w.v2.set('mine', { id: 'mine', amount: '1.00' });
    w.v2.set('bystander', { id: 'bystander', amount: '9.00' }); // a day made by a person: no link owns it
    w.links.set('sales_day|pa', landedLink('a', 'mine', '2026-12-01'));
    w.links.set('sales_day|pb', landedLink('b', 'foreign', '2026-12-02'));
    w.links.set('sales_day|pc', { ...landedLink('c', 'x', '2026-12-03'), state: 'refused', v2Table: null, v2Id: null, reason: 'no home' } as V1ReplayLinkRow);
    const r = await wipeReplay(input, ports);
    expect(r.counts).toMatchObject({ wiped: 1, refused: 1, errors: 1 });
    expect(w.v2.has('mine')).toBe(false);
    expect(w.v2.has('bystander')).toBe(true);
    expect([...w.links.keys()]).toEqual(['sales_day|pb']); // the blocked one keeps its link
    expect(w.audits).toHaveLength(1);
    expect(r.status).toBe('failed'); // something was left behind: the run says so
  });

  it('a wipe over an empty range does nothing and still audits', async () => {
    const { w, ports } = makePorts([]);
    const r = await wipeReplay(input, ports);
    expect(r.counts.wiped).toBe(0);
    expect(w.audits).toHaveLength(1);
  });
});

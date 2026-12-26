/**
 * T-725 R0 - `replayRun` and `wipeReplay`: the harness's state machine. docs/tasks/725-replay-harness.md rules 1-6.
 *
 * ## The rules this file is
 *  - Every v1 record of a replayed kind ends in exactly ONE link state: `landed` (a v2 document was made) or `refused` (a plain reason). A record is judged in ONE
 *    transaction that holds both the v2 document and its `landed` link: a refusal, a crash or a failed link write rolls the whole record back, so no half state exists.
 *    The `refused` link is written afterwards in a transaction of its own (the first one is gone).
 *  - A refusal is a `RefusalError` from the v2 domain or a `Refused` the kind returns. ANYTHING ELSE (a database error, a denied actor, v1 unreadable) is not a refusal:
 *    the record gets no link (so the next run tries it again), the error is counted, and the run ends `failed`.
 *  - Idempotent: a record already `landed` is not landed again. If its v1 document has changed since (content hash), the link is flagged `changed in v1` (red on the
 *    match page) and nothing is re-landed. A `refused` record is judged again every run (v2 may have changed).
 *  - A store is replayed only for dates on or before its "Last day on v1" (T-724) when one is set; null = no end.
 *  - Wipe removes only what the replay made (the kind's `wipe` refuses any row the replay did not create) and clears the links of what it removed.
 *  - Read-only on v1: the lister only reads.
 *
 * The transactions, the v1 lister, the kinds and the repo are PORTS (`ReplayPorts`) so the state machine is proved with in-memory fakes; `livePorts` wires the real ones.
 */
import { createHash, randomUUID } from 'node:crypto';
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, canonicalJson, cutoverRepo, posV1Repo, v1ReplayRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { addDays, parseBusinessDate } from '@shareat/core/datetime';
import { logger } from '@shareat/core/logger';
import { refuse, RefusalError } from '../shared/refusal';
import { ensureReplayActor } from './actor';
import { CHANGED_IN_V1 } from './constants';
import { REPLAY_KINDS } from './kinds';
import { emptyCounts, isOrgKind, type AnyReplayKind, type OrgReplayKind, type ReplayContext, type ReplayCounts, type ReplayKind, type ReplayStore, type V1Doc, type V1Lister } from './types';

/** The widest range one command may cover: a replay reads v1 and POS once per day per store. */
export const MAX_REPLAY_DAYS = 92;

type Repo = Pick<
  typeof v1ReplayRepo,
  'insertRun' | 'finishRun' | 'getLink' | 'insertLink' | 'rewriteLink' | 'setLinkReason' | 'deleteLink' | 'listLinks'
>;

export interface ReplayPorts {
  /** Runs `fn` in its own transaction: committed when it returns, rolled back when it throws. */
  inTx<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Gate + principal + stores: `authorize('run_legacy_replay')` for the operator, the replay actor, and the stores the command covers (those with a v1 ERP store id). */
  prepare(tx: Tx, input: { orgId: string; operatorId: string; storeIds?: readonly string[] }): Promise<{ actor: Actor; stores: ReplayStore[] }>;
  /** The store's "Last day on v1" (T-724), or null. */
  lastDay(tx: Tx, orgId: string, storeId: string): Promise<string | null>;
  /** T-777 WO-30: the date of the store's posted opening balance, or null. */
  openingDate?(tx: Tx, orgId: string, storeId: string): Promise<string | null>;
  repo: Repo;
  /** One org-level audit row for a wipe, by the operator. */
  auditWipe(tx: Tx, orgId: string, operatorId: string, runId: string, detail: Record<string, unknown>): Promise<void>;
  lister: V1Lister;
  kinds: Readonly<Record<string, AnyReplayKind>>;
  ctx: ReplayContext;
}

export interface ReplayInput {
  readonly orgId: string;
  /** The signed-in admin (the ERP page) or the person named on the command line: gated by `run_legacy_replay`. */
  readonly operatorId: string;
  readonly kinds: readonly string[];
  readonly from: string;
  readonly to: string;
  /** Empty or absent = every store that has a v1 ERP store id. */
  readonly storeIds?: readonly string[];
}

export interface ReplayResult {
  readonly runId: string;
  readonly status: 'succeeded' | 'failed';
  readonly counts: ReplayCounts;
}

/** The sha256 of the v1 document's canonical JSON: the same fields in another key order hash the same. */
export function v1ContentHash(data: Readonly<Record<string, unknown>>): string {
  return createHash('sha256').update(canonicalJson(data)).digest('hex');
}

export function livePorts(parts: { lister: V1Lister; ctx?: ReplayContext; lastDay?: ReplayPorts['lastDay'] }): ReplayPorts {
  return {
    inTx: (orgId, fn) => withOrgPrincipal(orgId, fn),
    async prepare(tx, input) {
      const operator: Actor = { personId: input.operatorId, orgId: input.orgId };
      await authorize(tx, operator, 'run_legacy_replay');
      const actor = await ensureReplayActor(tx, input.orgId, input.operatorId);
      const wanted = input.storeIds && input.storeIds.length > 0 ? new Set(input.storeIds) : null;
      const linked = (await posV1Repo.listLiveLinks(tx, input.orgId)).filter((l) => l.v1ErpStoreId !== null && (!wanted || wanted.has(l.storeId)));
      if (wanted) {
        const missing = [...wanted].filter((id) => !linked.some((l) => l.storeId === id));
        if (missing.length > 0) {
          throw refuse(`replay: store ${missing[0]} has no v1 ERP store id`, 'One of the stores has no old ERP store id saved, so there is no v1 data to read for it. Set it under Settings > Old POS link.');
        }
      }
      return { actor, stores: linked.map((l) => ({ storeId: l.storeId, name: l.storeName, v1StoreId: l.v1ErpStoreId! })) };
    },
    lastDay: parts.lastDay ?? ((tx, orgId, storeId) => v1ReplayRepo.v1LastDayOfStore(tx, orgId, storeId)),
    openingDate: (tx, orgId, storeId) => cutoverRepo.openingDateOfStore(tx, orgId, storeId),
    repo: v1ReplayRepo,
    async auditWipe(tx, orgId, operatorId, runId, detail) {
      await auditLogRepo.append(tx, orgId, {
        actorPersonId: operatorId,
        action: 'replay.wiped',
        storeId: null,
        entityId: runId,
        before: null,
        after: detail,
        source: 'manual',
      });
    },
    lister: parts.lister,
    kinds: REPLAY_KINDS,
    ctx: parts.ctx ?? {},
  };
}

/** Thrown inside a record's transaction to roll it back with a plain sentence. Never leaves this file. */
class RollBack extends Error {
  constructor(readonly sentence: string, readonly v1Checks?: Record<string, unknown>) {
    super(sentence);
  }
}

function validate(input: ReplayInput, kinds: Readonly<Record<string, AnyReplayKind>>): AnyReplayKind[] {
  for (const d of [input.from, input.to]) {
    try {
      parseBusinessDate(d);
    } catch {
      throw refuse(`replay: bad date ${JSON.stringify(d)}`, "That isn't a valid date. Use YYYY-MM-DD.");
    }
  }
  if (input.from.localeCompare(input.to) > 0) throw refuse('replay: from is after to', 'The first day is after the last day.');
  if (input.kinds.length === 0) throw refuse('replay: no kinds', 'Pick at least one kind of record to replay.');
  const out: AnyReplayKind[] = [];
  for (const name of input.kinds) {
    const k = kinds[name];
    if (!k) throw refuse(`replay: unknown kind ${JSON.stringify(name)}`, `"${name}" is not a kind this replay knows.`);
    out.push(k);
  }
  let days = 1;
  for (let d: string = input.from; d.localeCompare(input.to) < 0 && days <= MAX_REPLAY_DAYS + 1; d = addDays(parseBusinessDate(d), 1)) days += 1;
  if (days > MAX_REPLAY_DAYS) throw refuse(`replay: ${days} days exceeds ${MAX_REPLAY_DAYS}`, `Pick at most ${MAX_REPLAY_DAYS} days at a time.`);
  return out.sort((a, b) => a.order - b.order);
}

function sentenceOf(e: unknown): string {
  return e instanceof RefusalError ? e.userMessage : pgMessageOf(e);
}

function note(counts: ReplayCounts, text: string): void {
  counts.errors += 1;
  if (counts.errorNotes.length < 10) counts.errorNotes.push(text.slice(0, 300));
}

export async function replayRun(input: ReplayInput, ports: ReplayPorts): Promise<ReplayResult> {
  const kinds = validate(input, ports.kinds);
  const { orgId } = input;
  const begun = await ports.inTx(orgId, async (tx) => {
    const { actor, stores } = await ports.prepare(tx, { orgId, operatorId: input.operatorId, ...(input.storeIds ? { storeIds: input.storeIds } : {}) });
    const run = await ports.repo.insertRun(tx, {
      orgId,
      startedBy: input.operatorId,
      kinds: kinds.map((k) => k.kind),
      storeIds: input.storeIds ?? [],
      dateFrom: input.from,
      dateTo: input.to,
      mode: 'replay',
    });
    const lastDays = new Map<string, string | null>();
    const openingDates = new Map<string, string | null>();
    for (const s of stores) {
      lastDays.set(s.storeId, await ports.lastDay(tx, orgId, s.storeId));
      openingDates.set(s.storeId, (await ports.openingDate?.(tx, orgId, s.storeId)) ?? null);
    }
    return { actor, stores, runId: run.id, lastDays, openingDates };
  });

  const counts = emptyCounts();
  for (const kind of kinds) {
    // T-734 S5: an org-wide kind (loyalty) runs ONCE: no store, no date range, no "Last day on v1".
    if (isOrgKind(kind)) {
      await runOrgKind(ports, begun.actor, begun.runId, kind, counts);
      continue;
    }
    for (const store of begun.stores) {
      const lastDay = begun.lastDays.get(store.storeId) ?? null;
      // Rule 6: only dates on or before the store's Last day on v1; a store whose last day is before the range has nothing to replay.
      const to = lastDay && lastDay.localeCompare(input.to) < 0 ? lastDay : input.to;
      if (input.from.localeCompare(to) > 0) continue;
      let docs: V1Doc[];
      try {
        docs = await kind.listV1(ports.lister, store, input.from, to, { openingDate: begun.openingDates.get(store.storeId) ?? null });
      } catch (e) {
        note(counts, `${store.name} ${kind.label}: ${sentenceOf(e)}`);
        continue;
      }
      for (const doc of docs) {
        const date = kind.v1BusinessDate(doc);
        if (date.localeCompare(input.from) < 0 || date.localeCompare(to) > 0) continue; // the reader's range is advisory; the rule is ours
        counts.seen += 1;
        try {
          await judge(ports, begun.actor, begun.runId, kind, store, doc, counts, to);
        } catch (e) {
          logger.warn({ path: doc.path, err: pgMessageOf(e) }, 'replay: a record stopped on an error');
          note(counts, `${doc.path}: ${sentenceOf(e)}`);
        }
      }
    }
  }

  const status = counts.errors > 0 ? 'failed' : 'succeeded';
  await ports.inTx(orgId, (tx) => ports.repo.finishRun(tx, orgId, begun.runId, status, counts));
  return { runId: begun.runId, status, counts };
}

/** Judges ONE v1 record. Throws only for a non-refusal error (the record is left without a link). */
async function judge(ports: ReplayPorts, actor: Actor, runId: string, kind: ReplayKind, store: ReplayStore, doc: V1Doc, counts: ReplayCounts, runTo: string): Promise<void> {
  const { orgId } = actor;
  const hash = v1ContentHash(doc.data);
  const date = kind.v1BusinessDate(doc);
  const amount = kind.v1Amount(doc);
  const facts = { runId, storeId: store.storeId, businessDate: date, v1Hash: hash, v1Amount: amount };
  const existing = await ports.inTx(orgId, (tx) => ports.repo.getLink(tx, orgId, kind.kind, doc.path));

  if (existing?.state === 'landed') {
    const changed = existing.v1Hash !== hash;
    const flagged = existing.reason === CHANGED_IN_V1;
    if (changed && !flagged) await ports.inTx(orgId, (tx) => ports.repo.setLinkReason(tx, orgId, existing.id, CHANGED_IN_V1));
    if (!changed && flagged) await ports.inTx(orgId, (tx) => ports.repo.setLinkReason(tx, orgId, existing.id, null));
    if (changed) counts.changedInV1 += 1;
    else counts.alreadyLanded += 1;
    return;
  }

  let refusal: string | null = null;
  let refusalChecks: Record<string, unknown> | undefined;
  try {
    await ports.inTx(orgId, async (tx) => {
      const out = await kind.land(tx, actor, store, doc, { ...ports.ctx, runTo });
      if ('refused' in out) throw new RollBack(out.refused, out.v1Checks);
      const landed = { ...facts, state: 'landed' as const, v2Table: out.v2Table, v2Id: out.v2Id, reason: null, v1Checks: out.v1Checks ?? null };
      if (existing) await ports.repo.rewriteLink(tx, orgId, existing.id, landed);
      else await ports.repo.insertLink(tx, orgId, kind.kind, doc.path, landed);
    });
    counts.landed += 1;
    return;
  } catch (e) {
    if (e instanceof RollBack) {
      refusal = e.sentence;
      refusalChecks = e.v1Checks;
    }
    else if (e instanceof RefusalError) refusal = e.userMessage;
    else throw e;
  }

  // The record's transaction is gone; the refusal is its own small one.
  const refused = { ...facts, state: 'refused' as const, v2Table: null, v2Id: null, reason: refusal, v1Checks: refusalChecks ?? null };
  await ports.inTx(orgId, async (tx) => {
    if (existing) await ports.repo.rewriteLink(tx, orgId, existing.id, refused);
    else await ports.repo.insertLink(tx, orgId, kind.kind, doc.path, refused);
  });
  counts.refused += 1;
}

export async function wipeReplay(input: ReplayInput, ports: ReplayPorts): Promise<ReplayResult> {
  const kinds = validate(input, ports.kinds);
  const { orgId } = input;
  const begun = await ports.inTx(orgId, async (tx) => {
    const { actor } = await ports.prepare(tx, { orgId, operatorId: input.operatorId, ...(input.storeIds ? { storeIds: input.storeIds } : {}) });
    const run = await ports.repo.insertRun(tx, {
      orgId,
      startedBy: input.operatorId,
      kinds: kinds.map((k) => k.kind),
      storeIds: input.storeIds ?? [],
      dateFrom: input.from,
      dateTo: input.to,
      mode: 'wipe',
    });
    return { actor, runId: run.id };
  });

  const counts = emptyCounts();
  // Highest order first: a record is removed before what it depends on.
  for (const kind of [...kinds].sort((a, b) => b.order - a.order)) {
    // T-734 ruling 14: an org-wide kind may refuse to be wiped at all (v2 holds records of its own). Asked once, before this kind removes anything.
    if (isOrgKind(kind) && kind.wipeGuard) {
      const guard = kind.wipeGuard;
      const stop = await ports.inTx(orgId, (tx) => guard(tx, orgId));
      if (stop) {
        note(counts, `${kind.label}: ${stop}`);
        continue;
      }
    }
    // An org-wide kind's links carry no store and no date: the command's range does not select them.
    const links = await ports.inTx(orgId, (tx) =>
      isOrgKind(kind)
        ? ports.repo.listLinks(tx, orgId, { kinds: [kind.kind] })
        : ports.repo.listLinks(tx, orgId, { kinds: [kind.kind], ...(input.storeIds ? { storeIds: input.storeIds } : {}), from: input.from, to: input.to }),
    );
    for (const link of links) {
      counts.seen += 1;
      try {
        await wipeOne(ports, begun.actor, begun.runId, kind, link, counts);
      } catch (e) {
        note(counts, `${link.v1Path}: ${sentenceOf(e)}`);
      }
    }
  }

  const status = counts.errors > 0 ? 'failed' : 'succeeded';
  await ports.inTx(orgId, async (tx) => {
    await ports.repo.finishRun(tx, orgId, begun.runId, status, counts);
    await ports.auditWipe(tx, orgId, input.operatorId, begun.runId, {
      kinds: kinds.map((k) => k.kind),
      storeIds: input.storeIds ?? [],
      from: input.from,
      to: input.to,
      wiped: counts.wiped,
      refusedCleared: counts.refused,
      blocked: counts.errors,
    });
  });
  return { runId: begun.runId, status, counts };
}

async function wipeOne(ports: ReplayPorts, actor: Actor, runId: string, kind: AnyReplayKind, link: V1ReplayLinkRow, counts: ReplayCounts): Promise<void> {
  const { orgId } = actor;
  if (link.state === 'refused') {
    // Nothing was made for a refused record: its link is simply forgotten, so the next replay judges it afresh.
    await ports.inTx(orgId, (tx) => ports.repo.deleteLink(tx, orgId, link.id));
    counts.refused += 1;
    return;
  }
  try {
    await ports.inTx(orgId, async (tx) => {
      const out = await kind.wipe(tx, actor, link, runId);
      // A blocked wipe rolls the whole record back (a half-withdrawn day must not survive) and keeps the link.
      if (out !== 'wiped') throw new RollBack(out.blocked);
      await ports.repo.deleteLink(tx, orgId, link.id);
    });
    counts.wiped += 1;
  } catch (e) {
    if (e instanceof RollBack) throw new RollBack(`${link.v1Path} was kept: ${e.sentence}`);
    if (e instanceof RefusalError) throw new RollBack(`${link.v1Path} was kept: ${e.userMessage}`);
    throw e;
  }
}

/** T-734 S5: the whole of an org-wide kind in one run: list, judge each record, then the kind's settle step. */
async function runOrgKind(ports: ReplayPorts, actor: Actor, runId: string, kind: OrgReplayKind, counts: ReplayCounts): Promise<void> {
  let docs: V1Doc[];
  try {
    docs = await kind.listOrg(ports.ctx, actor.orgId);
  } catch (e) {
    note(counts, `${kind.label}: ${sentenceOf(e)}`);
    return;
  }
  for (const doc of docs) {
    counts.seen += 1;
    try {
      await judgeOrg(ports, actor, runId, kind, doc, counts);
    } catch (e) {
      logger.warn({ path: doc.path, err: pgMessageOf(e) }, 'replay: a loyalty record stopped on an error');
      note(counts, `${doc.path}: ${sentenceOf(e)}`);
    }
  }
  if (kind.settle) {
    try {
      const out = await kind.settle({ orgId: actor.orgId, actor, ctx: ports.ctx, inTx: (fn) => ports.inTx(actor.orgId, fn) });
      if (out.notes.length > 0) logger.info({ kind: kind.kind, notes: out.notes }, 'replay: a settle step changed balances');
    } catch (e) {
      note(counts, `${kind.label}: ${sentenceOf(e)}`);
    }
  }
}

/** The org-wide twin of `judge`: no store, no date; the link id is chosen first so the rows a kind makes carry it; a changed document of a MUTABLE kind is updated, not red (ruling 13). */
async function judgeOrg(ports: ReplayPorts, actor: Actor, runId: string, kind: OrgReplayKind, doc: V1Doc, counts: ReplayCounts): Promise<void> {
  const { orgId } = actor;
  const hash = v1ContentHash(doc.data);
  const facts = { runId, storeId: null, businessDate: null, v1Hash: hash, v1Amount: kind.v1Amount(doc), v1Checks: null };
  const existing = await ports.inTx(orgId, (tx) => ports.repo.getLink(tx, orgId, kind.kind, doc.path));

  if (existing?.state === 'landed') {
    const changed = existing.v1Hash !== hash;
    if (!changed) {
      if (existing.reason === CHANGED_IN_V1) await ports.inTx(orgId, (tx) => ports.repo.setLinkReason(tx, orgId, existing.id, null));
      counts.alreadyLanded += 1;
      return;
    }
    if (kind.mutable && kind.update) {
      let sentence: string | null = null;
      try {
        await ports.inTx(orgId, async (tx) => {
          const out = await kind.update!(tx, actor, doc, existing, ports.ctx);
          if (out !== 'updated') throw new RollBack(out.refused);
          await ports.repo.rewriteLink(tx, orgId, existing.id, { ...facts, state: 'landed', v2Table: existing.v2Table, v2Id: existing.v2Id, reason: null });
        });
        counts.landed += 1;
        return;
      } catch (e) {
        if (e instanceof RollBack) sentence = e.sentence;
        else if (e instanceof RefusalError) sentence = e.userMessage;
        else throw e;
      }
      // The change could not be applied: it is red on the match (the old v2 record stays), with the sentence in the log.
      logger.warn({ path: doc.path, sentence }, 'replay: a changed loyalty record could not be updated');
    }
    if (existing.reason !== CHANGED_IN_V1) await ports.inTx(orgId, (tx) => ports.repo.setLinkReason(tx, orgId, existing.id, CHANGED_IN_V1));
    counts.changedInV1 += 1;
    return;
  }

  const linkId = existing?.id ?? randomUUID();
  let refusal: string | null = null;
  try {
    await ports.inTx(orgId, async (tx) => {
      const out = await kind.land(tx, actor, doc, ports.ctx, { linkId });
      if ('refused' in out) throw new RollBack(out.refused);
      const landed = { ...facts, state: 'landed' as const, v2Table: out.v2Table, v2Id: out.v2Id, reason: null };
      if (existing) await ports.repo.rewriteLink(tx, orgId, existing.id, landed);
      else await ports.repo.insertLink(tx, orgId, kind.kind, doc.path, { ...landed, id: linkId });
    });
    counts.landed += 1;
    return;
  } catch (e) {
    if (e instanceof RollBack) refusal = e.sentence;
    else if (e instanceof RefusalError) refusal = e.userMessage;
    else throw e;
  }
  const refused = { ...facts, state: 'refused' as const, v2Table: null, v2Id: null, reason: refusal };
  await ports.inTx(orgId, async (tx) => {
    if (existing) await ports.repo.rewriteLink(tx, orgId, existing.id, refused);
    else await ports.repo.insertLink(tx, orgId, kind.kind, doc.path, refused);
  });
  counts.refused += 1;
}

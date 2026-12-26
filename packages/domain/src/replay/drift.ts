/**
 * T-735 S1 - the nightly "what changed in v1" check. docs/tasks/735-v1-nightly-drift-check.md.
 *
 * ## What it is
 * Every v1 record the replay copies is copied ONCE. If staff add, edit or delete a v1 record afterwards, v2 must not silently disagree. This lists v1 (the replay's own `kind.listV1`, read-only)
 * and compares it with `v1_replay_links`, the replay's memory of what it judged:
 *   - added:   a v1 document with no link;
 *   - edited:  the link's `v1_hash` differs from the canonical hash of the document now (`v1ContentHash`, the replay's own); for loyalty members only the BALANCE and STATUS count (`orgChanged`);
 *   - deleted: a link (landed or refused) whose v1 path is absent from the listing.
 * The baseline is the links, never "last night", so a missed night is covered by the next run.
 *
 * ## What it never does
 * It lands nothing, voids nothing, posts nothing. It writes `v1_drift` rows, refreshes `last_seen_at`, and sets the existing `changed in v1` flag on an EDITED LANDED link (the flag run.ts
 * already clears on a re-run). A finding clears itself when a later check finds v1 and the link agree; a person may dismiss a DELETED one with a reason (`dismissDrift`, audited).
 *
 * ## The rules that are easy to break
 *  - A kind or store whose listing THROWS is skipped and reported, never read as "everything was deleted": nothing is added, cleared or flagged for it.
 *  - Only findings inside the window just covered (and for a kind just listed) can clear; everything else stays open.
 *  - A dismissed deleted finding is never reopened for the same record.
 *  - The window per store AND kind is [max(today - N days, that kind's first replayed date), min(yesterday, the store's "Last day on v1")], and the store is checked until 7 days after that last day, then stops.
 *    A kind starts at its own first replayed date, so a kind not replayed for a stretch of days is not reported as "added" there.
 *  - The reader is INJECTED (`DriftDeps.lister`): no test touches Firestore.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, posV1Repo, v1DriftRepo, v1ReplayRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { addDays, parseBusinessDate } from '@shareat/core/datetime';
import { refuse } from '../shared/refusal';
import { assertFieldRules } from '../shared/field-rules-assert';
import { REPLAY_DRIFT_DISMISS_RULES } from '../field-rules/replay-drift';
import { loadRuleBook } from '../business-rules/rules';
import { CHANGED_IN_V1 } from './constants';
import { REPLAY_KINDS } from './kinds';
import { v1ContentHash } from './run';
import { isOrgKind, type AnyReplayKind, type OrgReplayKind, type ReplayContext, type ReplayKind, type ReplayStore, type V1Doc, type V1Lister } from './types';

/** A store is still checked this many days after its "Last day on v1", to catch late edits to its final week. */
export const DRIFT_TAIL_DAYS = 7;
/** The org-wide kinds the nightly check covers. Members only (BOSS, 16 Dec 2026): a member's balance or status changing is the signal; the replay re-run settles the ledger, so the ledger, rewards and redemptions are not read nightly. */
export const DRIFT_ORG_KINDS: readonly string[] = ['loyalty_member'];
/** Most v1 documents one night may read org-wide (T-735 spec, "Reads"). The org-wide pass is skipped, with a recorded reason, when it would push the night past this. */
export const DRIFT_READ_BUDGET = 50_000;
/** How the check words an automatic clearing on the finding. */
export const DRIFT_AGREE_AGAIN = 'v1 and the replay agree again';

export interface DriftDeps {
  readonly lister: V1Lister;
  /** The replay kinds; absent = the real registry. A test passes its own. */
  readonly kinds?: Readonly<Record<string, AnyReplayKind>>;
  /** The replay context an org-wide kind lists through (its `loyaltyReader`). Absent, the org-wide pass says so and is skipped. */
  readonly ctx?: ReplayContext;
  /** A night's read ceiling; absent = DRIFT_READ_BUDGET. A test passes a small one. */
  readonly readBudget?: number;
}

export interface DriftInput {
  /** Empty or absent = every store with a live v1 link. */
  readonly storeIds?: readonly string[];
  /** The Manila business date of "today"; the window ends yesterday. */
  readonly today: string;
}

export interface DriftReport {
  /** Stores actually compared. */
  readonly stores: number;
  /** Documents Firestore handed back to the check, BEFORE any filtering (a collection group is read once per store, so this is the real read cost). */
  readonly reads: number;
  readonly added: number;
  readonly edited: number;
  readonly deleted: number;
  /** Findings cleared because v1 and the links agree again. */
  readonly cleared: number;
  /** A store or kind whose listing failed: said, never read as a deletion. */
  readonly errors: readonly { readonly scope: 'store' | 'org'; /** null for an org-wide kind (loyalty): it has no store. */ readonly storeId: string | null; readonly storeName: string; readonly kind: string; readonly message: string }[];
  /** Per-store line for the job's detail: one entry per store compared or skipped, with the plain reason. */
  readonly notes: readonly string[];
}

function sentenceOf(e: unknown): string {
  const u = (e as { userMessage?: unknown } | null)?.userMessage;
  if (typeof u === 'string' && u.length > 0) return u;
  return pgMessageOf(e);
}

/** Wraps the reader so every document Firestore returns is counted at the source, before a kind filters it. Only the methods the real reader has are wrapped. */
export function countingLister(inner: V1Lister, add: (n: number) => void): V1Lister {
  const counted = <A extends unknown[]>(f: (...a: A) => Promise<V1Doc[]>) => async (...a: A): Promise<V1Doc[]> => {
    const docs = await f(...a);
    add(docs.length);
    return docs;
  };
  return {
    ...inner,
    list: counted(inner.list.bind(inner)),
    ...(inner.listByField ? { listByField: counted(inner.listByField.bind(inner)) } : {}),
    ...(inner.listByTime ? { listByTime: counted(inner.listByTime.bind(inner)) } : {}),
    ...(inner.listGroup ? { listGroup: counted(inner.listGroup.bind(inner)) } : {}),
  };
}

const later = (a: string, b: string): string => (a.localeCompare(b) >= 0 ? a : b);
const earlier = (a: string, b: string): string => (a.localeCompare(b) <= 0 ? a : b);

/** The two business rules, read for `today`. Off or on, and how many days back. */
export async function readDriftRules(tx: Tx, orgId: string, today: string): Promise<{ enabled: boolean; windowDays: number }> {
  const book = await loadRuleBook(tx, orgId, ['replay.drift_window_days', 'replay.drift_check_enabled']);
  return { enabled: book.valueOn('replay.drift_check_enabled', today).flag(), windowDays: book.valueOn('replay.drift_window_days', today).days() };
}

/**
 * The comparison for one organisation, with no person behind it (the scheduler's body and "Check now" both call it). Reads v1 through the injected lister and writes only `v1_drift` and the
 * `changed in v1` flag. The caller decides whether it may run (the nightly switch, the gate); this does not.
 */
export async function compareDrift(orgId: string, input: DriftInput, deps: DriftDeps, windowDays: number): Promise<DriftReport> {
  let reads = 0;
  const lister = countingLister(deps.lister, (n) => (reads += n));
  const kinds = deps.kinds ?? REPLAY_KINDS;
  const yesterday = addDays(parseBusinessDate(input.today), -1);
  const wanted = input.storeIds && input.storeIds.length > 0 ? new Set(input.storeIds) : null;
  const live = (await withOrgPrincipal(orgId, (tx) => posV1Repo.listLiveLinks(tx, orgId))).filter((l) => l.v1ErpStoreId !== null && (!wanted || wanted.has(l.storeId)));

  let storesDone = 0;
  let added = 0;
  let edited = 0;
  let deleted = 0;
  let cleared = 0;
  const errors: DriftReport['errors'][number][] = [];
  const notes: string[] = [];

  for (const link of live) {
    const store: ReplayStore = { storeId: link.storeId, name: link.storeName, v1StoreId: link.v1ErpStoreId! };
    // Rule 3: the store stops being checked 7 days after its "Last day on v1".
    if (link.v1LastDay !== null && addDays(parseBusinessDate(link.v1LastDay), DRIFT_TAIL_DAYS).localeCompare(input.today) < 0) {
      notes.push(`${store.name}: past its last day on v1 plus ${DRIFT_TAIL_DAYS} days, not checked`);
      continue;
    }
    const foot = await withOrgPrincipal(orgId, (tx) => v1DriftRepo.replayedFootprint(tx, orgId, store.storeId));
    if (foot.kinds.length === 0) {
      notes.push(`${store.name}: nothing replayed yet, not checked`);
      continue;
    }
    const to = link.v1LastDay !== null ? earlier(yesterday, link.v1LastDay) : yesterday;
    const floor = addDays(parseBusinessDate(input.today), -windowDays);
    const todo = foot.kinds.map((k) => ({ kindName: k.kind, from: later(floor, k.firstDate) })).filter((k) => k.from.localeCompare(to) <= 0);
    if (todo.length === 0) {
      notes.push(`${store.name}: no days to compare yet`);
      continue;
    }
    storesDone += 1;
    for (const { kindName, from } of todo) {
      const kind = kinds[kindName];
      // Org-wide kinds (loyalty) have no store or date; the footprint never lists them. They are checked once for the organisation, below the store loop.
      if (!kind || isOrgKind(kind)) continue;
      let docs: V1Doc[];
      try {
        docs = await kind.listV1(lister, store, from, to);
      } catch (e) {
        errors.push({ scope: 'store', storeId: store.storeId, storeName: store.name, kind: kindName, message: sentenceOf(e) });
        continue;
      }
      // The reader's range is advisory; the window is ours (the replay's own rule).
      const inWindow = docs.filter((d) => {
        const date = kind.v1BusinessDate(d);
        return date.localeCompare(from) >= 0 && date.localeCompare(to) <= 0;
      });
      const r = await withOrgPrincipal(orgId, (tx) => compareKind(tx, orgId, store, kind, inWindow, from, to));
      added += r.added;
      edited += r.edited;
      deleted += r.deleted;
      cleared += r.cleared;
    }
  }
  // The org-wide kinds: one pass for the organisation, outside the store loop. A named list of stores ("Check now" for some stores) is a store question, so it skips this.
  if (!wanted) {
    for (const kindName of DRIFT_ORG_KINDS) {
      const kind = kinds[kindName];
      if (!kind || !isOrgKind(kind)) continue;
      const links = await withOrgPrincipal(orgId, (tx) => v1ReplayRepo.listLinks(tx, orgId, { kinds: [kind.kind] }));
      if (links.length === 0) continue; // never replayed for this organisation: nothing to drift from
      const budget = deps.readBudget ?? DRIFT_READ_BUDGET;
      // Each live member costs two reads (the customer and its secrets/auth); the parked list one. The links known so far are the best guess before the list is read.
      const estimate = links.length * 2;
      if (reads + estimate > budget) {
        notes.push(`${kind.label}: not checked tonight - about ${estimate} v1 reads on top of the ${reads} already made would pass the ${budget} a night may use`);
        continue;
      }
      if (!deps.ctx?.loyaltyReader) {
        notes.push(`${kind.label}: not checked - no v1 loyalty reader is connected on this server (set V1_POS_FIRESTORE_KEY_PATH to a read-only key file for the v1 loyalty project)`);
        continue;
      }
      let docs: V1Doc[];
      try {
        docs = await kind.listOrg(deps.ctx, orgId);
      } catch (e) {
        errors.push({ scope: 'org', storeId: null, storeName: 'All stores', kind: kindName, message: sentenceOf(e) });
        continue;
      }
      reads += docs.length + docs.filter((d) => !d.path.startsWith(LEGACY_PREFIX)).length;
      const r = await withOrgPrincipal(orgId, (tx) => compareOrgKind(tx, orgId, kind, docs, links));
      added += r.added;
      edited += r.edited;
      deleted += r.deleted;
      cleared += r.cleared;
    }
  }
  return { stores: storesDone, reads, added, edited, deleted, cleared, errors, notes };
}

/** The v1 path prefix of a parked (legacy) loyalty member: it has no secrets/auth read. */
const LEGACY_PREFIX = 'legacyLoyaltyCustomers/';

/**
 * Has an org-wide record changed in a way drift cares about? Members: BALANCE + STATUS only (BOSS ruling, T-735). The link already holds what the replay read as the balance (`v1_amount`, from `v1Amount`),
 * and a parked record that was claimed reads as no amount at all (parseMember refuses it), so comparing the two covers both; a name, phone-metadata or last-visit edit does not flag.
 */
function orgChanged(kind: OrgReplayKind, link: V1ReplayLinkRow, doc: V1Doc): boolean {
  return (link.v1Amount ?? null) !== (kind.v1Amount(doc) ?? null);
}

/** One org-wide kind, ONE transaction: the same three findings as a store kind, with no store and no date. A changed balance is only flagged here: the replay re-run settles it (replayBalanceOf), the check never does. */
async function compareOrgKind(tx: Tx, orgId: string, kind: OrgReplayKind, docs: readonly V1Doc[], links: readonly V1ReplayLinkRow[]) {
  const byPath = new Map(links.map((l) => [l.v1Path, l]));
  const docPaths = new Set(docs.map((d) => d.path));
  const dismissed = await v1DriftRepo.dismissedDeletedPathsOrgWide(tx, orgId, kind.kind);
  const seen = new Set<string>();
  let added = 0;
  let edited = 0;
  let deleted = 0;
  for (const doc of docs) {
    const link = byPath.get(doc.path);
    if (!link) {
      await v1DriftRepo.upsertOpen(tx, orgId, { storeId: null, kind: kind.kind, v1Path: doc.path, businessDate: null, change: 'added' });
      seen.add(doc.path);
      added += 1;
    } else if (orgChanged(kind, link, doc)) {
      await v1DriftRepo.upsertOpen(tx, orgId, { storeId: null, kind: kind.kind, v1Path: doc.path, businessDate: null, change: 'edited' });
      if (link.state === 'landed' && link.reason !== CHANGED_IN_V1) await v1ReplayRepo.setLinkReason(tx, orgId, link.id, CHANGED_IN_V1);
      seen.add(doc.path);
      edited += 1;
    }
  }
  for (const link of links) {
    if (docPaths.has(link.v1Path) || dismissed.has(link.v1Path)) continue;
    await v1DriftRepo.upsertOpen(tx, orgId, { storeId: null, kind: kind.kind, v1Path: link.v1Path, businessDate: null, change: 'deleted' });
    seen.add(link.v1Path);
    deleted += 1;
  }
  let cleared = 0;
  for (const open of await v1DriftRepo.listOpenOrgWide(tx, orgId, kind.kind)) {
    if (seen.has(open.v1Path)) continue;
    await v1DriftRepo.clearAuto(tx, orgId, open.id, DRIFT_AGREE_AGAIN);
    const flagged = byPath.get(open.v1Path);
    if (flagged && flagged.reason === CHANGED_IN_V1) await v1ReplayRepo.setLinkReason(tx, orgId, flagged.id, null);
    cleared += 1;
  }
  return { added, edited, deleted, cleared };
}

/** One store, one kind, one window, in ONE transaction: the findings, the flag, and the clearing of what no longer holds. */
async function compareKind(tx: Tx, orgId: string, store: ReplayStore, kind: ReplayKind, docs: readonly V1Doc[], from: string, to: string) {
  const win = { storeId: store.storeId, kind: kind.kind, from, to };
  const links = await v1ReplayRepo.listLinks(tx, orgId, { kinds: [kind.kind], storeIds: [store.storeId], from, to });
  const byPath = new Map(links.map((l) => [l.v1Path, l]));
  const docPaths = new Set(docs.map((d) => d.path));
  const dismissed = await v1DriftRepo.dismissedDeletedPaths(tx, orgId, win);
  const seen = new Set<string>();
  let added = 0;
  let edited = 0;
  let deleted = 0;

  for (const doc of docs) {
    const link = byPath.get(doc.path);
    const businessDate = kind.v1BusinessDate(doc);
    if (!link) {
      // A path seen elsewhere (another store's link) is not "added" here: the unique key is org + kind + path.
      if (await v1ReplayRepo.getLink(tx, orgId, kind.kind, doc.path)) continue;
      await v1DriftRepo.upsertOpen(tx, orgId, { storeId: store.storeId, kind: kind.kind, v1Path: doc.path, businessDate, change: 'added' });
      seen.add(doc.path);
      added += 1;
    } else if (link.v1Hash !== v1ContentHash(doc.data)) {
      await v1DriftRepo.upsertOpen(tx, orgId, { storeId: store.storeId, kind: kind.kind, v1Path: doc.path, businessDate, change: 'edited' });
      // The existing red flag on the match page; the v2 document and the stored hash are left alone.
      if (link.state === 'landed' && link.reason !== CHANGED_IN_V1) await v1ReplayRepo.setLinkReason(tx, orgId, link.id, CHANGED_IN_V1);
      seen.add(doc.path);
      edited += 1;
    }
  }
  for (const link of links) {
    if (docPaths.has(link.v1Path) || link.businessDate === null) continue;
    if (dismissed.has(link.v1Path)) continue;
    await v1DriftRepo.upsertOpen(tx, orgId, { storeId: store.storeId, kind: kind.kind, v1Path: link.v1Path, businessDate: link.businessDate, change: 'deleted' });
    seen.add(link.v1Path);
    deleted += 1;
  }

  // A finding in this window that tonight's comparison no longer reproduces has cleared itself.
  let cleared = 0;
  for (const open of await v1DriftRepo.listOpenInWindow(tx, orgId, win)) {
    if (seen.has(open.v1Path)) continue;
    await v1DriftRepo.clearAuto(tx, orgId, open.id, DRIFT_AGREE_AGAIN);
    // v1 reverted: take the red flag back off the link, the same transaction that closes the finding.
    const flagged = byPath.get(open.v1Path);
    if (flagged && flagged.reason === CHANGED_IN_V1) await v1ReplayRepo.setLinkReason(tx, orgId, flagged.id, null);
    cleared += 1;
  }
  return { added, edited, deleted, cleared };
}

/**
 * "Check now": a person with `run_legacy_replay` runs the check for the stores they name (or all) as of `today`. The nightly switch does not gate it: a person pressed the button.
 * Returns the report; the caller words it.
 */
export async function checkV1Drift(actor: Actor, input: DriftInput, deps: DriftDeps): Promise<DriftReport> {
  await withOrgPrincipal(actor.orgId, (tx) => authorize(tx, actor, 'run_legacy_replay'));
  const { windowDays } = await withOrgPrincipal(actor.orgId, (tx) => readDriftRules(tx, actor.orgId, input.today));
  return compareDrift(actor.orgId, input, deps, windowDays);
}

/** The open findings, for the replay page. Gated like the page itself. */
export async function loadDrift(tx: Tx, actor: Actor, input: { storeIds?: readonly string[] } = {}) {
  await authorize(tx, actor, 'run_legacy_replay');
  return v1DriftRepo.listOpen(tx, actor.orgId, input);
}

/** How many findings are open: the ERP home badge. `run_legacy_replay` holders only; anyone else gets null (no badge, no refusal on the home page). */
export async function countOpenDrift(tx: Tx, actor: Actor): Promise<number> {
  await authorize(tx, actor, 'run_legacy_replay');
  return v1DriftRepo.countOpen(tx, actor.orgId);
}

/** Dismisses ONE open DELETED finding with a reason. Added and edited findings are never dismissed: they clear only when a re-run makes v1 and the link agree. Audited. */
export async function dismissDrift(tx: Tx, actor: Actor, input: { driftId: string; reason: string }): Promise<void> {
  await authorize(tx, actor, 'run_legacy_replay');
  // Authorize first, then the reason rule (T-440 S9 order); the same rule set drives the live check on the page.
  const reason = input.reason.trim();
  assertFieldRules(REPLAY_DRIFT_DISMISS_RULES, { reason });
  const row = await v1DriftRepo.dismissDeleted(tx, actor.orgId, input.driftId, actor.personId, reason);
  if (!row) {
    throw refuse(`drift: ${input.driftId} is not an open deleted finding`, 'Only a finding about a record deleted in v1 can be dismissed, and only while it is still open. Added or edited records clear when you re-run the replay.');
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'replay.drift_dismissed',
    storeId: row.storeId,
    entityId: row.id,
    before: { change: row.change, kind: row.kind, v1Path: row.v1Path, businessDate: row.businessDate },
    after: { reason },
    source: 'web',
  });
}

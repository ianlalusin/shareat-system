/**
 * T-725 R0 - the replay harness's vocabulary. docs/tasks/725-replay-harness.md.
 *
 * A KIND is one sort of v1 record (R0: `sales_day`). The harness (run.ts) owns the state machine; a kind owns only what is specific to its records: how to list
 * them, what they are worth in v1, how to land one THROUGH THE V2 DOMAIN, how to take one back out, and what v2 holds for the match.
 */
import type { Actor } from '@shareat/auth';
import type { Tx } from '@shareat/db';
import type { Money } from '@shareat/core/money';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import type { ImportFetchers } from '../sales-days/import';
import type { V1ErpDoc, V1ErpDocLister } from '../pos/v1-erp-feed';
import type { V1PhotoReader } from './photo';

/**
 * A v1 document. subject is for the org-wide loyalty kinds only: the member's PHONE, kept in memory so a record can be landed, while path (what the link stores) carries a keyed hash of it
 * (ruling 15). It is never part of the content hash, a link, a log line or a match row.
 */
export interface V1Doc extends V1ErpDoc {
  readonly subject?: string;
  /** T-777 WO-30, the `cash_transfer` kind only: what its listing worked out; never part of the content hash. */
  readonly transfer?: { readonly landDate: string; readonly hasReport: boolean; readonly openingDate: string | null; readonly lookedBack: boolean };
  /** T-777 WO-30, the `remittance` kind only: the v1 path of each of `data.transfers`, in order; never part of the content hash. */
  readonly transferPaths?: readonly string[];
}
export type V1Lister = V1ErpDocLister;

/** What a listing may need from v2. `openingDate` is the date of the store's posted opening balance, or null. */
export interface V1ListFacts {
  readonly openingDate: string | null;
}

/** A v2 store the replay may read, with the v1 store it answers to. */
export interface ReplayStore {
  readonly storeId: string;
  readonly name: string;
  readonly v1StoreId: string;
}

/** A record landed: the v2 table and row the replay made. */
export interface Landed {
  readonly v2Table: string;
  readonly v2Id: string;
  /** T-726: v1 values for fields ANOTHER v2 record owns, saved on the link for the match to compare later. */
  readonly v1Checks?: Record<string, unknown>;
}

/** A record the replay will not land: one plain sentence. Never thrown: returned, so the harness rolls the record back and writes the refusal. */
export interface Refused {
  readonly refused: string;
  /** T-726: saved on the refused link too (the GAP list reads `gap.<field>` keys from it). */
  readonly v1Checks?: Record<string, unknown>;
}

/** What a kind needs from the world that a test replaces. */
export interface ReplayContext {
  /** The POS and v1 ERP readers `importSalesDay` calls; undefined = the live ones. */
  readonly fetchers?: ImportFetchers;
  /** T-732: reads the v1 proof photos (read-only; injected, never the live Storage in a test). Absent = every invoice lands without a photo and says so. */
  readonly photos?: V1PhotoReader;
  /** T-734 S5: the v1 loyalty reader (INJECTED: a test hands in documents; nothing here touches Firestore). Absent = the loyalty kinds refuse to run, with one plain sentence. */
  readonly loyaltyReader?: LoyaltyV1Reader;
  /** T-777 S6: the last day of the running command for this store. */
  readonly runTo?: string;
}

/** T-734 S5: read-only access to the v1 loyalty collections (project shareat-hub-v2). Every method only reads. */
export interface LoyaltyV1Reader {
  /** loyaltyRewards/* */
  rewards(): Promise<V1ErpDoc[]>;
  /** customers/{phone}: the doc id is the phone. */
  members(): Promise<V1ErpDoc[]>;
  /** legacyLoyaltyCustomers/* */
  legacyMembers(): Promise<V1ErpDoc[]>;
  /** `customers/{phone}/secrets/auth` of one member (read-only; holds `passwordHash`); null when the member has none. */
  secretOf(phone: string): Promise<V1ErpDoc | null>;
  /** `customers/{phone}/pointsLedger/*` of one member. */
  ledgerOf(phone: string): Promise<V1ErpDoc[]>;
  /** loyaltyRedemptions/* */
  redemptions(): Promise<V1ErpDoc[]>;
  /** loyaltyLogs* (the log collections). */
  logs(): Promise<V1ErpDoc[]>;
}

/** What a record's amount means. A match compares php to the centavo and points as whole numbers (T-734 S5). */
export type ReplayUnit = 'php' | 'points';

export interface WipeBlocked {
  readonly blocked: string;
}

export interface ReplayKind {
  readonly kind: string;
  /** Default 'php'. */
  readonly unit?: ReplayUnit;
  /** Plain label for the page. */
  readonly label: string;
  /** Lower first. A wipe runs the highest first, so a record is removed before what it depends on. */
  readonly order: number;
  /** The v1 documents of one store whose business date is in [from, to]. Read-only. */
  listV1(lister: V1Lister, store: ReplayStore, from: string, to: string, facts?: V1ListFacts): Promise<V1Doc[]>;
  /** The record's money in v1 as pesos with two decimals, or null when the kind has none. */
  v1Amount(doc: V1Doc): Money | null;
  /** The record's Manila business date, `YYYY-MM-DD`. */
  v1BusinessDate(doc: V1Doc): string;
  /** Lands one record through the v2 domain as `actor`. Throws `RefusalError` (a domain refusal) or returns `Refused`; either makes the harness roll the record back. */
  land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, ctx: ReplayContext): Promise<Landed | Refused>;
  /** What v2 holds for this kind per store and business date (live documents the replay made), for the match. */
  v2Totals(tx: Tx, orgId: string, input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string }): Promise<{ storeId: string; businessDate: string; count: number; amount: string; extra?: Record<string, string> }[]>;
  /** Takes back a record this replay landed. Returns `WipeBlocked` (with a plain reason) for a row the replay did not make or cannot withdraw; never touches such a row. */
  wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string): Promise<'wiped' | WipeBlocked>;
}

export interface ReplayCounts {
  seen: number;
  landed: number;
  refused: number;
  alreadyLanded: number;
  changedInV1: number;
  wiped: number;
  errors: number;
  errorNotes: string[];
}

export const emptyCounts = (): ReplayCounts => ({ seen: 0, landed: 0, refused: 0, alreadyLanded: 0, changedInV1: 0, wiped: 0, errors: 0, errorNotes: [] });

/**
 * T-734 S5 - an ORG-WIDE kind: not cut by a store or a date (loyalty belongs to the organisation; a store's "Last day on v1" does not apply). The harness runs it once per command, its links carry no store
 * and no business date, and its match is ONE row. mutable (ruling 13): a landed record whose v1 document changed is UPDATED through update (a member's balance difference is a correcting ledger
 * row), not red.
 */
export interface OrgReplayKind {
  readonly kind: string;
  readonly label: string;
  readonly order: number;
  readonly scope: 'org';
  readonly unit: ReplayUnit;
  readonly mutable: boolean;
  /** The v1 documents, read-only; path is the link's hashed path and subject the phone, when there is one. */
  listOrg(ctx: ReplayContext, orgId: string): Promise<V1Doc[]>;
  /** The record's points (or pesos) in v1 as a two-decimal figure, or null when it has none. */
  v1Amount(doc: V1Doc): Money | null;
  /** meta.linkId is the id the link will have; rows the kind makes carry it. */
  land(tx: Tx, actor: Actor, doc: V1Doc, ctx: ReplayContext, meta: { readonly linkId: string }): Promise<Landed | Refused>;
  /** A landed record whose v1 document changed (mutable kinds only). */
  update?(tx: Tx, actor: Actor, doc: V1Doc, link: V1ReplayLinkRow, ctx: ReplayContext): Promise<'updated' | Refused>;
  /** After the kind's records: a step that needs them all (a member's balance against v1). Each unit of work runs in its own transaction (inTx). */
  settle?(run: { readonly orgId: string; readonly actor: Actor; readonly ctx: ReplayContext; inTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> }): Promise<{ readonly settled: number; readonly notes: readonly string[] }>;
  /** What v2 holds for the match: records the replay landed, their points, and (members) how many correcting v1_sync rows it had to add. */
  v2Org(tx: Tx, orgId: string): Promise<{ count: number; amount: string; synced: number }>;
  /** Asked ONCE before a wipe starts: a plain sentence when this kind must not be wiped at all right now (v2 holds records of its own), else null. */
  wipeGuard?(tx: Tx, orgId: string): Promise<string | null>;
  wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string): Promise<'wiped' | WipeBlocked>;
}

export type AnyReplayKind = ReplayKind | OrgReplayKind;
export const isOrgKind = (k: AnyReplayKind): k is OrgReplayKind => (k as OrgReplayKind).scope === 'org';

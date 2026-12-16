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

export type V1Doc = V1ErpDoc;
export type V1Lister = V1ErpDocLister;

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
}

export interface WipeBlocked {
  readonly blocked: string;
}

export interface ReplayKind {
  readonly kind: string;
  /** Plain label for the page. */
  readonly label: string;
  /** Lower first. A wipe runs the highest first, so a record is removed before what it depends on. */
  readonly order: number;
  /** The v1 documents of one store whose business date is in [from, to]. Read-only. */
  listV1(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<V1Doc[]>;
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

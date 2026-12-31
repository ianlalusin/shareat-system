'use client';

/**
 * T-527 - what the shell hands down to a tab: the store, the polled lists, the outbox as it stands, the cached menu, and the ways to send. The shell owns
 * every one of these (one poll, one drain); a tab only reads them. A tab outside the shell (a test) gets `null`, and the Orders tab then shows nothing.
 */
import { createContext, useContext, type MutableRefObject } from 'react';
import type { NewPosEvent, PosEvent, PosEventResult } from '@/lib/pos-device';
import type { SessionBody } from '../_orders/project';
import type { SnapshotOrdersPart } from './use-device-sync';
import type { LobbyPoll } from '../_lobby/use-lobby-poll';
import type { PosPollSignals } from './pos-state';
import type { OnlinePoll } from '../_online/use-online-poll';

export interface PosContextValue {
  storeId: string | null;
  /** A live pairing: this is the store tablet. A phone or a kitchen browser is not (row 447: it reads orders, it does not take them). */
  paired: boolean;
  /** The signed-in person; offline, `offlineActorPersonId` takes over (T-526 R5). */
  personId: string;
  offlineActorPersonId: string | null;
  /** The name of whoever is selling now (the offline cashier when there is one): the receipt's CASHIER line. */
  personName?: string;
  online: boolean;
  /** DEF-985: sales are waiting and the server is not taking them, though the till is online. */
  stuck?: boolean;
  /** The state poll's open stands (T-524 `listOpenStands` rows); null until the first answer, or when this person may not read them. */
  openStands: unknown[] | null;
  /** The server answered but gave no list of open stands (an error, or a good answer without one): waiting for it is pointless. */
  openStandsFailed?: boolean;
  /** T-529: the polled kitchen and refill queues and the open package tables; each null until the first answer or when this person may not read it. */
  kitchenQueue?: unknown[] | null;
  refillQueue?: unknown[] | null;
  refillTables?: unknown[] | null;
  /** T-681 S3: the pending change requests (full rows for the cashier, {sessionId, kind} for a server's badges); null for anyone else. */
  changeRequests?: unknown[] | null;
  /** T-654 S2: today's sold-out marks of this store: the state poll's list while online, the cached snapshot's offline. Empty when there are none. */
  soldOut?: readonly { menuItemId: string; variantId: string | null }[];
  /** The POS words this person holds now (the offline cashier's own list while one is signed in offline). */
  held?: ReadonlySet<string>;
  stateVersion: number | null;
  pendingEvents: PosEvent[];
  ordersSnapshot: SnapshotOrdersPart | null;
  /** T-559: the menu clock, in ms: the time of its last tick (a daypart boundary, app resume, back online). The priced views read it as "now". */
  clockAt?: number;
  /** The table bodies the Orders tab has fetched, written by it and read by the shell's refusal notice (a cancelled line names its stand from here). */
  bodiesRef: MutableRefObject<Record<string, SessionBody | undefined>>;
  /** T-644: the waiting line the shell polls on every tab (the poll is what keeps diner check-in open); idle until the first answer, and always idle off the store tablet. */
  lobby?: LobbyPoll;
  /** T-778: the website orders the shell polls, for the Online tab and its badge. */
  siteOrders?: OnlinePoll;
  /** T-778: a table whose Pay screen the Orders tab should open, asked for by the Online tab's Pay. */
  payRequest?: string | null;
  requestPay?: (sessionId: string | null) => void;
  /** Lightweight change fingerprints from `/api/pos/state` so PhoneRequests and BirthdayPrompt skip idle polls. */
  pollSignals?: PosPollSignals | null;
  /** T-755 S2: queues a till event, marking it `offlineActor` when it is made under an offline sign-in. Every screen queues through `queueOf(pos)`, never `enqueue` directly; only a test context may leave it out. */
  enqueue?: (event: NewPosEvent) => Promise<PosEvent>;
  requestDrain: () => void;
  setResultsHandler: (handler: ((sent: PosEvent[], results: PosEventResult[]) => void) | null) => void;
}

export const PosContext = createContext<PosContextValue | null>(null);
export const usePos = (): PosContextValue | null => useContext(PosContext);

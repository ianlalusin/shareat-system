/**
 * T-755 S2 (audit S-04) - the one place an event learns it was made under an offline sign-in. The flag is put on the event when it is QUEUED and travels on the stored
 * outbox row, so a later online sign-in never changes what an already queued event says. An event made under a normal PIN sign-in carries no field at all.
 */
import { enqueue, type NewPosEvent, type PosEvent } from '@/lib/pos-device';

export const withOfflineFlag = (offlineActor: boolean, event: NewPosEvent): NewPosEvent => (offlineActor ? { ...event, offlineActor: true } : event);

/** The shell's queue function: `getActor` is read at the moment of queuing (a ref, so the latest sign-in state), never at send time. */
export const makeShellEnqueue =
  (getActor: () => boolean, queue: (e: NewPosEvent) => Promise<PosEvent> = enqueue) =>
  (event: NewPosEvent): Promise<PosEvent> =>
    queue(withOfflineFlag(getActor(), event));

/** What a screen queues with: the shell's flagging queue. A context with none (a test render outside the shell) falls back to the plain queue. */
export const queueOf = (pos: { enqueue?: (e: NewPosEvent) => Promise<PosEvent> }): ((e: NewPosEvent) => Promise<PosEvent>) => pos.enqueue ?? enqueue;

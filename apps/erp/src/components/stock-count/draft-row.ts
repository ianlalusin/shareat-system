/**
 * The draft behind one row of a count (T-783). No React: the order of saves is decided here and nowhere else.
 *
 * One save of a row is in flight at a time and the next one sends what is in the boxes THEN, so an older answer can never
 * overwrite a newer number. Rows live outside the components, so a failed save keeps its typing when the room tab changes.
 */

import { formatNumberEntry } from '@/lib/number-entry';

/** A box as a form would submit it: the app's thousands commas (NumericEntry adds them on focus) are not a change. */
export const plain = (v: string): string => formatNumberEntry(v, { decimal: true, negative: true, group: false });

export interface SaveResult {
  readonly ok: boolean;
  readonly reason?: string;
  /** Server clock of the save, compared with the clock of a later page read. */
  readonly at?: number;
  /** Stored values of boxes the person did not change (an inherited or cleared cost). */
  readonly set?: Readonly<Record<number, string>>;
  /** Boxes the server no longer holds anything for (the line was deleted): the typing stays, and counts as unsaved. */
  readonly emptied?: readonly number[];
}

export type Sender = (values: readonly string[], changed: readonly boolean[]) => Promise<SaveResult>;

export interface RowState {
  readonly values: readonly string[];
  readonly saved: readonly string[];
  readonly status: 'idle' | 'saving' | 'saved' | 'error';
  readonly error: string | null;
}

export const SAVE_PAUSE_MS = 1000;
export const NOT_SAVED = 'Not saved. Check the connection.';

const key = (v: readonly string[]) => JSON.stringify(v.map(plain));

export class DraftRow {
  private state: RowState;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private failed: string | null = null;
  /** A save whose answer never came: the server may hold what was sent, so nothing on screen counts as saved. */
  private unsure = false;
  private at: number;

  constructor(
    public label: string,
    initial: readonly string[],
    public send: Sender,
    readAt: number,
  ) {
    this.state = { values: initial, saved: initial, status: 'idle', error: null };
    this.at = readAt;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getState = (): RowState => this.state;

  get dirty(): boolean {
    return this.unsure || key(this.state.values) !== key(this.state.saved);
  }

  private update(patch: Partial<RowState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  type(index: number, value: string): void {
    const values = this.state.values.map((v, i) => (i === index ? value : v));
    this.update({ values, ...(this.state.status === 'saved' ? { status: 'idle' as const } : {}) });
    this.clearTimer();
    this.timer = setTimeout(() => void this.pump(), SAVE_PAUSE_MS);
  }

  /** The person left the box. */
  leave(): void {
    this.clearTimer();
    void this.pump();
  }

  /** Save all: a failed save is tried again. True when nothing is left to save. */
  async flush(): Promise<boolean> {
    this.clearTimer();
    this.failed = null;
    await this.pump();
    if (this.dirty && this.failed === null) await this.pump();
    return !this.dirty;
  }

  /** The count takes no more typing (locked, or the books are open): only what the server holds is shown. */
  reset(values: readonly string[], readAt: number): void {
    this.clearTimer();
    this.failed = null;
    this.unsure = false;
    this.at = readAt;
    this.update({ values, saved: values, status: 'idle', error: null });
  }

  /** A newer page read shows what the server holds (someone else counted); unsaved typing is never replaced. */
  adopt(values: readonly string[], readAt: number): void {
    if (readAt <= this.at || this.dirty || this.running) return;
    this.at = readAt;
    if (key(values) !== key(this.state.saved)) this.update({ values, saved: values, status: 'idle', error: null });
  }

  private pump(): Promise<void> {
    if (this.running) return this.running;
    if (!this.dirty) {
      // Typed back to what is stored: an earlier refusal no longer applies.
      if (this.state.status === 'error') this.update({ status: 'idle', error: null });
      return Promise.resolve();
    }
    if (key(this.state.values) === this.failed) return Promise.resolve();
    this.running = this.drain().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async drain(): Promise<void> {
    let sent0: readonly string[] = this.state.saved;
    while (this.dirty && key(this.state.values) !== this.failed) {
      const sent = this.state.values;
      const changed = sent.map((v, i) => this.unsure || plain(v) !== plain(this.state.saved[i]!));
      this.update({ status: 'saving', error: null });
      let result: SaveResult;
      try {
        result = await this.send(sent.map(plain), changed);
      } catch {
        this.unsure = true;
        result = { ok: false, reason: NOT_SAVED };
      }
      if (result.ok) {
        sent0 = sent;
        this.failed = null;
        this.unsure = false;
        if (result.at !== undefined) this.at = Math.max(this.at, result.at);
        const values = [...this.state.values];
        const saved = [...sent];
        for (const n of result.emptied ?? []) saved[n] = '';
        for (const [i, v] of Object.entries(result.set ?? {})) {
          const n = Number(i);
          if (!changed[n] && values[n] === sent[n] && plain(v) !== plain(values[n]!)) values[n] = saved[n] = v;
        }
        this.update({ values, saved });
      } else if (key(this.state.values) === key(sent)) {
        this.failed = key(sent);
        this.update({ status: 'error', error: result.reason ?? NOT_SAVED });
        return;
      }
    }
    // Nothing left to send: saved, or typed back to what is stored while a refused save was in the air.
    this.update({ status: key(this.state.values) === key(sent0) ? 'saved' : 'idle' });
  }
}

const scopes = new Map<string, Map<string, DraftRow>>();

export function draftRow(scope: string, rowKey: string, make: () => DraftRow): DraftRow {
  // On the server this module is shared by every request: nothing may be remembered there.
  if (typeof window === 'undefined') return make();
  let rows = scopes.get(scope);
  if (!rows) scopes.set(scope, (rows = new Map()));
  let row = rows.get(rowKey);
  if (!row) rows.set(rowKey, (row = make()));
  return row;
}

/** Finishes every unsaved row of a count, in every room. Returns the labels of those that still failed. */
export async function flushDrafts(scope: string): Promise<string[]> {
  const rows = [...(scopes.get(scope)?.values() ?? [])];
  const done = await Promise.all(rows.map(async (r) => ((await r.flush()) ? null : r.label)));
  return done.filter((l): l is string => l !== null);
}

export function hasUnsaved(scope: string): boolean {
  return [...(scopes.get(scope)?.values() ?? [])].some((r) => r.dirty);
}

export function dropDrafts(scope?: string): void {
  if (scope === undefined) scopes.clear();
  else scopes.delete(scope);
}

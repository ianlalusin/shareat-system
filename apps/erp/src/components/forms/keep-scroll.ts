/** T-684 — the decisions behind `KeepScroll`, pure so they are testable without a browser. */
export const WATCH_MS = 10_000;
/** A jump smaller than this is the person nudging, not the framework resetting. */
const JUMP_PX = 40;

export interface Pending {
  readonly pathname: string;
  readonly y: number;
  readonly at: number;
}

export type Decision = { action: 'ignore' } | { action: 'stop' } | { action: 'restore'; y: number };

/** A server-action form (React gives it a `javascript:` action) or an explicit POST; never a GET form. */
export function isActionForm(form: HTMLFormElement): boolean {
  if (form.getAttribute('data-keep-scroll') === 'off') return false;
  const action = form.getAttribute('action') ?? '';
  if (action.startsWith('javascript:')) return true;
  return (form.getAttribute('method') ?? '').toLowerCase() === 'post';
}

export function decideRestore(p: Pending, now: { pathname: string; hash: string; y: number }): Decision {
  if (now.pathname !== p.pathname) return { action: 'stop' };
  if (now.hash) return { action: 'stop' };
  if (p.y <= JUMP_PX) return { action: 'stop' };
  if (p.y - now.y > JUMP_PX) return { action: 'restore', y: p.y };
  return { action: 'ignore' };
}

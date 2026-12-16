/** The reason a landed link carries once its v1 document has changed since it landed. Red on the match page; never silently re-landed. */
export const CHANGED_IN_V1 = 'changed in v1';

/** What a command and the match page run when nobody names a kind. Loyalty (T-734 S5) is org-wide and is NOT here: it runs only by explicit choice. */
export const DEFAULT_REPLAY_KINDS: readonly string[] = ['sales_day'];

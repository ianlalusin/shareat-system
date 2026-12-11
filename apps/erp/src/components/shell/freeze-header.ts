/** UX batch §9: the "freeze table headers" preference. Default ON; only an explicit 'off' cookie turns it off. Same shape as theme-state.ts (read on the server, written by the client). */
export const FREEZE_HEADER_COOKIE = 'shareat_freeze_header';
export const parseFreezeHeader = (raw: string | undefined | null): 'on' | 'off' => (raw === 'off' ? 'off' : 'on');

/** T-725 R0 - the registry of replay kinds. R1-R5 add one line each. */
import { remittanceKind } from './remittance';
import { salesDayKind } from './sales-day';
import type { ReplayKind } from './types';

export const REPLAY_KINDS: Readonly<Record<string, ReplayKind>> = { [salesDayKind.kind]: salesDayKind, [remittanceKind.kind]: remittanceKind };


/** What a replay runs when no kind is chosen: sales days only. Remittances move money, so they run only by an explicit choice (the ERP button never offers them until Ian approves). */
export const DEFAULT_REPLAY_KINDS: readonly string[] = [salesDayKind.kind];

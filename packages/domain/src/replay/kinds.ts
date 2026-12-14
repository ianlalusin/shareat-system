/** T-725 R0 - the registry of replay kinds. R1-R5 add one line each. */
import { remittanceKind } from './remittance';
import { salesDayKind } from './sales-day';
import type { ReplayKind } from './types';

export const REPLAY_KINDS: Readonly<Record<string, ReplayKind>> = { [salesDayKind.kind]: salesDayKind, [remittanceKind.kind]: remittanceKind };


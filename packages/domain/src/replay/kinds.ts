/** T-725 R0 - the registry of replay kinds. R1-R5 add one line each. */
import { salesDayKind } from './sales-day';
import { LOYALTY_KINDS } from './loyalty';
import type { AnyReplayKind } from './types';

/** Every kind the harness knows. A command runs only the kinds it is told to (`DEFAULT_REPLAY_KINDS` is just sales days): the loyalty kinds run by explicit choice. */
export const REPLAY_KINDS: Readonly<Record<string, AnyReplayKind>> = { [salesDayKind.kind]: salesDayKind, ...LOYALTY_KINDS };


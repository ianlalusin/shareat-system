/**
 * T-689 audit fix (M1) - what did the person change, judged against what they SAW.
 *
 * A one-form save posts every field, and the form may have been open for minutes. Diffing the posted form against the CURRENT row
 * would write back every field the person never touched, undoing someone else's edit in the meantime. So the form also posts the
 * values it was OPENED with, and the save decides per field:
 *   - posted = opened          -> the person did not change it: never written (`skip`);
 *   - posted != opened, and the row still holds what was opened (or already holds what was posted) -> `apply`;
 *   - posted != opened, and someone else changed the row since -> `stale`: refuse the whole save, nothing written.
 * With no `opened` (a caller that does not send it) the opened value IS the current one, which is the old behaviour.
 */
import { refuse } from './refusal';
import { refuseAtField } from './field-refusal';

export type Verdict = 'skip' | 'apply' | 'stale';

export function judge<T>(opened: T, posted: T, current: T, same: (a: T, b: T) => boolean = (a, b) => a === b): Verdict {
  if (same(posted, opened)) return 'skip';
  if (same(current, opened)) return 'apply';
  if (same(current, posted)) return 'skip';
  return 'stale';
}

/** The refusal for a field the person changed that someone else also changed since the form was opened. */
export function staleRefusal(field: string, what: string) {
  return refuseAtField(field, refuse(`stale edit: ${what} ${field}`, `Someone else changed this ${what} since you opened it — reopen and try again.`));
}

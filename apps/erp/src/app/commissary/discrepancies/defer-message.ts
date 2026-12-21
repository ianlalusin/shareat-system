/**
 * The sentence for a refused Defer. A second deferral is refused by a database trigger, whose text carries the discrepancy's uuid
 * ("discrepancy <uuid> was already deferred to <date> - a second deferral is refused, decide it"). `errorMessage` hides every uuid,
 * so the page reads "This discrepancy was already deferred to <date> ...". Not a `'use server'` file, so a test can import it.
 */
import { errorMessage } from '../../../lib/constraint-messages';

export function deferRefusal(error: unknown): string {
  const message = errorMessage(error).replace(/^discrepancy \[hidden\] /i, 'This discrepancy ');
  return message.includes('already deferred') ? message : `Could not defer: ${message}`;
}

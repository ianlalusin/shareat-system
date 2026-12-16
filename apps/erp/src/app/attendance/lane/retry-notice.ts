/** T-663: a retry stopped by a temporary database fault says so (with the real reason), instead of 'unknown'. */
export function retryNotice(result: { stillStuckBecause: string | null; transientReason: string | null }): string {
  if (result.transientReason) return `Could not retry just now: the database had a temporary problem (${result.transientReason}). Nothing about the event has changed; try again in a minute.`;
  return `Still stuck: ${result.stillStuckBecause ?? 'unknown'}. Nothing about it has changed yet.`;
}

/**
 * T-664 - what the Messenger webhook has received lately, so a failing connection explains itself on /settings/social.
 *
 * One row per POST that reached `receiveWebhook`: when, the outcome, the counts, and for ignored events the page ids (public, not secrets).
 * ⛔ A row never carries the body, the signature, a token or a secret - there is no field for any of them.
 */
export type WebhookOutcomeKind = 'no_signature' | 'signature_mismatch' | 'secret_unreadable' | 'bad_body' | 'accepted';

export interface WebhookDelivery {
  readonly at: Date;
  readonly outcome: WebhookOutcomeKind;
  readonly stored: number;
  readonly ignored: number;
  readonly stale: number;
  /** Distinct page ids of the ignored events (not connected, not verified for this body, or paused). At most MAX_IGNORED_PAGE_IDS. */
  readonly ignoredPageIds: readonly string[];
}

export const WEBHOOK_HEALTH_CAP = 50;
export const MAX_IGNORED_PAGE_IDS = 5;

// shortcut: in-memory, lost on restart and per-process; upgrade to a table if the app ever runs more than one process
// Held on globalThis so the webhook route and the settings page see ONE buffer even if the bundler gives each its own copy of this module.
const g = globalThis as unknown as { __shareatWebhookDeliveries?: WebhookDelivery[] };
const ring: WebhookDelivery[] = (g.__shareatWebhookDeliveries ??= []);

export function recordWebhookDelivery(d: { at?: Date; outcome: WebhookOutcomeKind; stored?: number; ignored?: number; stale?: number; ignoredPageIds?: readonly string[] }): void {
  ring.unshift({
    at: d.at ?? new Date(),
    outcome: d.outcome,
    stored: d.stored ?? 0,
    ignored: d.ignored ?? 0,
    stale: d.stale ?? 0,
    ignoredPageIds: [...new Set(d.ignoredPageIds ?? [])].slice(0, MAX_IGNORED_PAGE_IDS),
  });
  if (ring.length > WEBHOOK_HEALTH_CAP) ring.length = WEBHOOK_HEALTH_CAP;
}

/** Newest first. A copy: the caller cannot change the buffer. */
export function recentWebhookDeliveries(): WebhookDelivery[] {
  return ring.slice();
}

/** One plain-words sentence for a row. */
export function describeWebhookDelivery(d: WebhookDelivery): string {
  switch (d.outcome) {
    case 'no_signature':
      return 'Refused: no signature';
    case 'signature_mismatch':
      return 'Refused: the signature did not match the app secret saved here. Paste the App secret again (Meta: App settings > Basic).';
    case 'secret_unreadable':
      return "This page's saved secret cannot be read. Reconnect the page.";
    case 'bad_body':
      return 'Facebook sent nothing we could read';
    case 'accepted': {
      const parts: string[] = [];
      if (d.stored > 0) parts.push(`Accepted: ${d.stored} ${d.stored === 1 ? 'message' : 'messages'} saved`);
      if (d.ignored > 0) {
        const ids = d.ignoredPageIds.length > 0 ? `page id ${d.ignoredPageIds.join(', ')}` : 'a page';
        parts.push(`Ignored: ${ids} is not connected or is paused`);
      }
      if (d.stale > 0) parts.push(`${d.stale} older than 24 hours, not saved`);
      return parts.length > 0 ? parts.join('. ') : 'Accepted: nothing to save (not a customer message)';
    }
  }
}

/**
 * T-654 S1 - everything about talking to Meta, with no database. Pure and injectable, so the tests run with no network and no Postgres.
 *
 *  - `signatureMatches`: Meta signs the RAW body of every webhook delivery with the app secret (`X-Hub-Signature-256: sha256=<hex>`). Compared in constant time.
 *  - `secretsEqual`: constant-time comparison of two secrets of any length (both are hashed first, so the length is not leaked).
 *  - `parseWebhook`: the payload reduced to the customer messages we store. Echoes (our own sends), reads, deliveries and postbacks are dropped; an attachment with no text
 *    becomes a placeholder, never the file.
 *  - `sendMessengerText`: the Graph API Send call (`messaging_type: RESPONSE`), through an injectable HTTP client. The page token travels in the Authorization header, never in the
 *    URL, and no error text from Meta is ever shown (it can echo a token): a failure becomes one plain sentence.
 *
 * ⛔ Only `fetchPageIdForToken` logs (status, numeric codes, cause code); nothing puts a secret, Meta's reply text or a customer's text into a log or an error.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { AiProviderError, type HttpClient } from '@shareat/ai';
import { logger } from '@shareat/core/logger';

export const GRAPH_VERSION = 'v21.0';
export const MAX_WEBHOOK_BYTES = 256 * 1024;
export const MAX_MESSAGE_CHARS = 2000;

/** The only shape a signature header may have. Checked BEFORE any database read, so a request with no valid-looking header costs nothing. */
export const SIGNATURE_SHAPE = /^sha256=[0-9a-f]{64}$/;

/** An event older than this is not stored (Meta retries for a day at most; an older timestamp is a replay). */
export const MAX_EVENT_AGE_MS = 24 * 60 * 60 * 1000;

/** True when `header` is `sha256=<hex>` and the hex is the HMAC-SHA256 of `raw` under `appSecret`. Constant time; any other shape is false. */
export function signatureMatches(raw: Buffer | string, header: string | null | undefined, appSecret: string): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const given = header.slice('sha256='.length);
  if (!/^[0-9a-fA-F]{64}$/.test(given)) return false;
  const expected = createHmac('sha256', appSecret).update(raw).digest();
  return timingSafeEqual(Buffer.from(given, 'hex'), expected);
}

/** Constant-time equality of two strings of any length. */
export function secretsEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

export interface InboundEvent {
  readonly pageId: string;
  /** Meta's page-scoped id of the customer. */
  readonly psid: string;
  /** Meta's message id: what makes a retried delivery a no-op. */
  readonly mid: string;
  readonly text: string;
  readonly at: Date;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The customer messages in one webhook body, or null when the body is not a page event at all. Never throws. */
export function parseWebhook(raw: Buffer | string): InboundEvent[] | null {
  let body: unknown;
  try {
    body = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
  } catch {
    return null;
  }
  if (!isObj(body) || body.object !== 'page' || !Array.isArray(body.entry)) return null;
  const out: InboundEvent[] = [];
  for (const entry of body.entry) {
    if (!isObj(entry) || typeof entry.id !== 'string' || !Array.isArray(entry.messaging)) continue;
    for (const m of entry.messaging) {
      if (!isObj(m) || !isObj(m.sender) || typeof m.sender.id !== 'string' || !isObj(m.message)) continue;
      const msg = m.message;
      if (msg.is_echo === true) continue; // our own send, coming back
      if (typeof msg.mid !== 'string' || msg.mid === '') continue;
      if (m.sender.id === entry.id) continue; // the page talking to itself
      let text = typeof msg.text === 'string' ? msg.text.trim() : '';
      if (text === '' && Array.isArray(msg.attachments) && msg.attachments.length > 0) {
        const first = msg.attachments[0];
        text = isObj(first) && first.type === 'image' ? '[photo]' : '[attachment]';
      }
      if (text === '') continue;
      const ts = typeof m.timestamp === 'number' && Number.isFinite(m.timestamp) ? m.timestamp : null;
      out.push({
        pageId: entry.id,
        psid: m.sender.id,
        mid: msg.mid.slice(0, 400),
        text: text.length > MAX_MESSAGE_CHARS ? text.slice(0, MAX_MESSAGE_CHARS) : text,
        at: ts !== null ? new Date(ts) : new Date(),
      });
    }
  }
  return out;
}

/**
 * GET /me?fields=id with a PAGE token answers with that page's own id. A connect form uses it to prove the token belongs to the page id typed next to it.
 * Returns the id, or WHY it failed: unreachable / refused (HTTP status and Meta's numeric codes only) / unreadable reply. One warn line per failure. Meta's message text (it can
 * echo a token) is never kept, shown or logged, and neither is the token.
 */
export type PageIdResult =
  | { readonly ok: true; readonly pageId: string }
  | { readonly ok: false; readonly kind: 'unreachable'; readonly reason: string }
  | { readonly ok: false; readonly kind: 'refused'; readonly status: number; readonly code?: number; readonly subcode?: number }
  | { readonly ok: false; readonly kind: 'bad_reply' };

const intOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);

export async function fetchPageIdForToken(http: HttpClient, pageToken: string): Promise<PageIdResult> {
  let res;
  try {
    res = await http({
      url: `https://graph.facebook.com/${GRAPH_VERSION}/me?fields=id`,
      method: 'GET',
      headers: { authorization: `Bearer ${pageToken}` },
      body: '',
      timeoutMs: 15_000,
    });
  } catch (e) {
    const ai = e instanceof AiProviderError ? e : null;
    const reason = ai?.causeCode ?? (ai?.kind === 'timeout' ? 'timeout' : 'network error');
    logger.warn({ kind: 'unreachable', reason }, 'social: page check could not reach Facebook');
    return { ok: false, kind: 'unreachable', reason };
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    parsed = null;
  }
  if (res.status < 200 || res.status >= 300) {
    const err = isObj(parsed) && isObj(parsed.error) ? parsed.error : null;
    const code = intOf(err?.code);
    const subcode = intOf(err?.error_subcode);
    logger.warn({ kind: 'refused', status: res.status, code, subcode }, 'social: Facebook refused the page check');
    return { ok: false, kind: 'refused', status: res.status, ...(code !== undefined ? { code } : {}), ...(subcode !== undefined ? { subcode } : {}) };
  }
  if (isObj(parsed) && typeof parsed.id === 'string' && /^[0-9]{5,30}$/.test(parsed.id)) return { ok: true, pageId: parsed.id };
  logger.warn({ kind: 'bad_reply', status: res.status }, 'social: Facebook sent an unreadable page check reply');
  return { ok: false, kind: 'bad_reply' };
}

/**
 * `ok:false` with `ambiguous: true` means the request may have reached Facebook (a timeout or a network error after the request was sent): the caller must NOT treat it as "nothing was
 * sent", and must not allow an automatic retry. Without `ambiguous`, Facebook answered with a refusal, so nothing was sent.
 */
export type SendOutcome =
  | { readonly ok: true; readonly messageId: string | null }
  | { readonly ok: false; readonly reason: string; readonly ambiguous?: false }
  | { readonly ok: false; readonly reason: string; readonly ambiguous: true };

export const SEND_UNCONFIRMED = 'We could not confirm this reply reached Facebook. Check the chat on Facebook, then mark it below.';

const SEND_FAILED = 'Facebook did not accept the message, so nothing was sent. Try again in a moment; if it keeps failing, tell whoever looks after the system.';
const TOKEN_REJECTED = 'Facebook refused the page token, so nothing was sent. An admin needs to paste a new page token in Settings > Inbox pages.';
const OUTSIDE_WINDOW = 'Facebook says this customer is outside the 24-hour window, so nothing was sent.';

/** POST /me/messages as the page. `fetch` is injected: tests hand a fake and no network is used. */
export async function sendMessengerText(http: HttpClient, input: { pageToken: string; psid: string; text: string }): Promise<SendOutcome> {
  let res;
  try {
    res = await http({
      url: `https://graph.facebook.com/${GRAPH_VERSION}/me/messages`,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${input.pageToken}` },
      body: JSON.stringify({ recipient: { id: input.psid }, messaging_type: 'RESPONSE', message: { text: input.text } }),
      timeoutMs: 15_000,
    });
  } catch {
    // a timeout or a dropped connection: Facebook may well have received and delivered it
    return { ok: false, reason: SEND_UNCONFIRMED, ambiguous: true };
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    parsed = null;
  }
  if (res.status >= 200 && res.status < 300 && isObj(parsed) && !isObj(parsed.error) && typeof parsed.message_id === 'string' && parsed.message_id !== '') {
    return { ok: true, messageId: parsed.message_id.slice(0, 400) };
  }
  // a 5xx, or a 2xx we cannot read or that carries no message id: Facebook may have delivered it. Only a 4xx is a definite refusal.
  if (res.status >= 500 || (res.status >= 200 && res.status < 300 && !(isObj(parsed) && isObj(parsed.error)))) return { ok: false, reason: SEND_UNCONFIRMED, ambiguous: true };
  const err = isObj(parsed) && isObj(parsed.error) ? parsed.error : null;
  const code = err && typeof err.code === 'number' ? err.code : null;
  const sub = err && typeof err.error_subcode === 'number' ? err.error_subcode : null;
  if (code === 190 || res.status === 401) return { ok: false, reason: TOKEN_REJECTED };
  if (code === 10 || sub === 2018278) return { ok: false, reason: OUTSIDE_WINDOW };
  return { ok: false, reason: SEND_FAILED };
}

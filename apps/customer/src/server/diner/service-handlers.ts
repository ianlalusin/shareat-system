import 'server-only';
import { cancelDinerBillRequest, listDinerService, loadDinerBill, STAFF_CALLED_SENTENCE, submitDinerBillRequest, submitDinerCall, submitDinerGriller } from '@shareat/domain';
import { withDinerPrincipal } from '@shareat/db';
import { BodyTooLarge, fail, json, readJsonObject, SENTENCES } from '../lobby/http';
import { argsOf, caller, guarded, phoneLimiter } from './menu-handlers';

/** T-757 (S-13): per joined phone, per minute. Bill request and cancel share one count. Constants beside MENU_HASH_LIMIT's pattern. */
export const BILL_REQUEST_LIMIT = 6;
export const BILL_READ_LIMIT = 30;
export const SERVICE_SEND_LIMIT = 10;
export const SERVICE_LIST_LIMIT = 30;
const billRequestLimit = phoneLimiter(BILL_REQUEST_LIMIT);
const billReadLimit = phoneLimiter(BILL_READ_LIMIT);
const serviceSendLimit = phoneLimiter(SERVICE_SEND_LIMIT);
const serviceListLimit = phoneLimiter(SERVICE_LIST_LIMIT);

/**
 * T-733 - the diner's service and bill routes as thin glue. Every rule (one open call per table, the griller on offer, the waiting limit, the bill's figure) is in packages/domain/src/diner;
 * this file only checks the signed session cookie and the settings (the same checks as the menu and request routes), reads the capped body, runs the domain call as the NOLOGIN role
 * `shareat_diner` and answers a typed refusal with its one plain sentence. A request carries a kind, an optional preset reason and the phone's id for it - never a price.
 * The bill is read-only and private to one phone: never cached. There is no route that takes money.
 */
export async function handleServiceSend(req: Request): Promise<Response> {
  return guarded('service-send', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    const over = serviceSendLimit(c);
    if (over) return over;
    let body: Record<string, unknown> | null;
    try {
      body = await readJsonObject(req);
    } catch (err) {
      if (err instanceof BodyTooLarge) return fail(413, SENTENCES.tooLarge);
      throw err;
    }
    if (!body) return fail(422, 'That request could not be sent. Try again.');
    if (body.kind === 'call_staff') {
      const sent = await withDinerPrincipal(c.cfg.orgId, (tx) => submitDinerCall(tx, argsOf(c), { requestId: body.requestId as string, reason: (body.reason as string | null | undefined) ?? null }));
      return json(200, { ok: true, request: sent.request, replay: sent.replay, alreadyCalled: sent.alreadyCalled, ...(sent.alreadyCalled ? { message: STAFF_CALLED_SENTENCE } : {}) });
    }
    if (body.kind === 'griller') {
      const sent = await withDinerPrincipal(c.cfg.orgId, (tx) => submitDinerGriller(tx, argsOf(c), { requestId: body.requestId as string }));
      return json(200, { ok: true, request: sent.request, replay: sent.replay, alreadyCalled: false });
    }
    return fail(422, 'That request could not be sent. Try again.');
  });
}

/** T-738 S3: "Request bill" and its Cancel. One open request per table; the phone sends only its own retry id, never a price or a table. */
export async function handleBillRequest(req: Request): Promise<Response> {
  return guarded('bill-request', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    const over = billRequestLimit(c);
    if (over) return over;
    let body: Record<string, unknown> | null;
    try {
      body = await readJsonObject(req);
    } catch (err) {
      if (err instanceof BodyTooLarge) return fail(413, SENTENCES.tooLarge);
      throw err;
    }
    if (!body) return fail(422, 'That request could not be sent. Try again.');
    if (body.action === 'request') {
      const sent = await withDinerPrincipal(c.cfg.orgId, (tx) => submitDinerBillRequest(tx, argsOf(c), { requestId: body.requestId as string }));
      return json(200, { ok: true, request: sent.request, replay: sent.replay, alreadyRequested: sent.alreadyRequested });
    }
    if (body.action === 'cancel') {
      const done = await withDinerPrincipal(c.cfg.orgId, (tx) => cancelDinerBillRequest(tx, argsOf(c), { requestId: body.requestId as string }));
      return json(200, { ok: true, request: done.request, wrote: done.wrote });
    }
    return fail(422, 'That request could not be sent. Try again.');
  });
}

export async function handleServiceList(req: Request): Promise<Response> {
  return guarded('service-list', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    const over = serviceListLimit(c);
    if (over) return over;
    const state = await withDinerPrincipal(c.cfg.orgId, (tx) => listDinerService(tx, argsOf(c)));
    return json(200, { ok: true, ...state });
  });
}

export async function handleBill(req: Request): Promise<Response> {
  return guarded('bill', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    const over = billReadLimit(c);
    if (over) return over;
    const bill = await withDinerPrincipal(c.cfg.orgId, (tx) => loadDinerBill(tx, argsOf(c)));
    return json(200, { ok: true, bill });
  });
}

import 'server-only';
import { listDinerRequests, submitDinerRequest } from '@shareat/domain';
import { withDinerPrincipal } from '@shareat/db';
import { BodyTooLarge, fail, json, readJsonObject, SENTENCES } from '../lobby/http';
import { argsOf, caller, guarded } from './menu-handlers';

/**
 * T-723 - the diner's order-request routes as thin glue. Every rule (what may be asked, the caps, refill pacing, the waiting limit, the replay) is in packages/domain/src/diner/orders.ts;
 * this file only checks the signed session cookie and the settings (the same checks as the menu routes), reads the capped body, runs the domain call as the NOLOGIN role `shareat_diner`
 * and answers a typed refusal with its one plain sentence. The phone's id for the request is its idempotency key: a retry sends the same id and gets the stored answer.
 * A request carries items, sizes, choices and quantities, never a price. Private to one phone: never cached.
 */
export async function handleRequestSend(req: Request): Promise<Response> {
  return guarded('requests-send', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    let body: Record<string, unknown> | null;
    try {
      body = await readJsonObject(req);
    } catch (err) {
      if (err instanceof BodyTooLarge) return fail(413, SENTENCES.tooLarge);
      throw err;
    }
    if (!body) return fail(422, 'That order could not be sent. Try again.');
    const sent = await withDinerPrincipal(c.cfg.orgId, (tx) =>
      submitDinerRequest(tx, argsOf(c), { requestId: body.requestId as string, kind: body.kind as 'addon' | 'refill', lines: body.lines as never }),
    );
    return json(200, { ok: true, request: sent.request, replay: sent.replay });
  });
}

export async function handleRequestList(req: Request): Promise<Response> {
  return guarded('requests-list', async () => {
    const c = caller(req);
    if (c instanceof Response) return c;
    const requests = await withDinerPrincipal(c.cfg.orgId, (tx) => listDinerRequests(tx, argsOf(c)));
    return json(200, { ok: true, requests });
  });
}

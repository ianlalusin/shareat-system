import { env } from '@shareat/core/env';
import { publicKeyOf } from '@shareat/core/face-seal';
import { readTerminalCall, reply } from '../_terminal';

export const dynamic = 'force-dynamic';

/**
 * T-659 S4 (BOSS H2) - the PUBLIC key an offline clock tablet seals a face punch to. The tablet fetches it while online and caches it; it is derived from the one server secret
 * (`FACE_SEAL_PRIVATE_KEY`), so there is nothing else to configure. A public key is not a secret, but the route still wants a terminal token: nobody else has business with it.
 * 503 while the server has no key (then a tablet cannot park a punch offline; the online route is unaffected).
 */
export async function GET(request: Request): Promise<Response> {
  const call = await readTerminalCall(request, 'begin', { needsBody: false });
  if (!call.ok) return call.response;
  const privateKey = env().FACE_SEAL_PRIVATE_KEY;
  if (!privateKey) return reply(503, { ok: false, message: 'Offline clock-in is not set up on the server yet.' });
  return reply(200, { ok: true, publicKey: await publicKeyOf(privateKey) });
}

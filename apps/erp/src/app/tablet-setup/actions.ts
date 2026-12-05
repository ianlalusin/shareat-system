'use server';

/**
 * T-667 S3 - the one server action of `/tablet-setup`: set THIS browser up as a store's Cashier tablet.
 *
 * ⛔ No rule is re-implemented here. `setUpStoreTablet` authorizes (`pair_pos_tablet` at the store the server resolves), refuses a browser
 * that is already a live tablet, checks the replace confirm against the label it loads, pairs, and gives the cash register - all in one
 * transaction. This action reads the form (store, name, retyped name) and this browser's own tablet cookie, calls it, and shows the sentence.
 * The store id comes from the form only to NAME the store; the capability is checked at that store, never trusted from the screen.
 *
 * ⚠️ `redirect()` is called after the `try` (it throws to signal), as the sign-in actions do.
 */
import { redirect } from 'next/navigation';
import { authorize, signOut } from '@shareat/auth';
import { refuse } from '@shareat/db';
import { assertFieldRules, setUpStoreTablet } from '@shareat/domain';
import { TABLET_SETUP_RULES } from '@shareat/domain/field-rules';
import { requireActor, readSessionToken, clearSessionCookie, setPosTabletCookie, readPosTabletToken } from '../../lib/session';
import { errorMessage } from '../../lib/constraint-messages';
import { redirectWithFlash } from '../../lib/flash';
import { withOrgPrincipal } from '../expenses/lib';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** On success: the cookie holding the new secret is set, the manager's own session ends (the tablet lands on Employee ID + PIN) and the browser goes to `/sign-in`. */
export async function setUpTabletAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/tablet-setup');
  const storeId = str(fd, 'storeId');
  const deviceToken = await readPosTabletToken();
  let token: string;
  try {
    // Authorize first (the form's rules are checked after the gate, T-440 S9); `setUpStoreTablet` authorizes again as its own first statement.
    if (!UUID.test(storeId)) throw refuse(`setUpTabletAction: store ${storeId} is not an id`, 'Pick a store.');
    await withOrgPrincipal(actor.orgId, (tx) => authorize(tx, actor, 'pair_pos_tablet', { storeId }));
    assertFieldRules(TABLET_SETUP_RULES, fd);
    ({ token } = await withOrgPrincipal(actor.orgId, (tx) =>
      setUpStoreTablet(tx, actor, { storeId, label: str(fd, 'label'), deviceToken, replacePairingId: str(fd, 'replacePairingId') || null, replaceConfirm: str(fd, 'replaceConfirm') }),
    ));
  } catch (err) {
    return await redirectWithFlash('/tablet-setup', {}, { error: errorMessage(err) });
  }
  await setPosTabletCookie(token);
  const session = await readSessionToken();
  if (session) await signOut(null, session);
  await clearSessionCookie();
  redirect('/sign-in');
}

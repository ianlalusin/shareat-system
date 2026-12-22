'use server';

/**
 * Server action for `/settings/pages`.
 *
 * Authorization lives inside `setStaffPageVisible` / `setBusinessRule` (`manage_business_rules`, admin only), which also writes the
 * `business_rule.changed` audit row. This action reads the form, calls the domain, revalidates the affected routes and flashes the result.
 */
import { revalidatePath } from 'next/cache';
import { setStaffPageVisible, staffPageSwitchForRoute } from '@shareat/domain';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { keepTyping } from '../../../lib/keep-typing';
import { redirectWithFlash } from '@/lib/flash';
import { STAFF_PAGE_EDIT } from './typed-forms';
import { withOrgPrincipal } from './lib';

const PAGE = '/settings/pages';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function setStaffPageSwitchAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const route = str(fd, 'route');
  const managers = str(fd, 'managers') === 'on';
  const staff = str(fd, 'staff') === 'on';
  const sw = staffPageSwitchForRoute(route);
  let r: { outcome: 'changed' | 'unchanged'; managers: boolean; staff: boolean };
  try {
    r = await withOrgPrincipal(actor.orgId, (tx) => setStaffPageVisible(tx, actor, { route, managers, staff }));
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err), typed: keepTyping(fd, STAFF_PAGE_EDIT, sw?.key ?? 'unknown', { actorId: actor.personId }) });
  }
  revalidatePath(PAGE);
  revalidatePath('/', 'layout');
  if (sw) revalidatePath(sw.route);
  const who = r.staff ? 'everyone' : r.managers ? 'managers and admins' : 'admins only';
  return await redirectWithFlash(PAGE, {}, { ok: r.outcome === 'unchanged' ? 'Nothing changed.' : `${sw?.label ?? 'Page'} is now visible to ${who}.` });
}

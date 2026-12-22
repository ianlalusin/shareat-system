'use server';

/**
 * Server actions for store creation and management. T-222.
 *
 * Thin adapters: parse `FormData`, call the gated function, redirect with a message. ⭐ The actor
 * comes from the session, never the form (T-138, `tests/unit/no-client-supplied-actor.test.ts`).
 *
 * ⚠️ **No authorization is written here.** It lives in `packages/domain/src/stores/service.ts`, so a
 * second caller cannot skip it — a rule in one route file is a rule the next route file misses,
 * which is how DEF-180 happened.
 */
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { authorize, can } from '@shareat/auth';
import {
  assertFieldRules,
  assertMaySwitchStorePosMode,
  checkModeInput,
  CANONICAL_POSITION_DEFAULTS,
  createDaypart,
  createStore,
  deactivateStore,
  reactivateStore,
  retireDaypart,
  fieldOfRefusal,
  refuseAtField,
  saveStore,
  setStoreOpeningDate,
  setStorePosMode,
  updateDaypart,
} from '@shareat/domain';
import { ADMIN_STORE_CREATE_RULES, ADMIN_STORE_POS_MODE_RULES } from '@shareat/domain/field-rules';

// Derived, never hand-typed — T-336 §1's own lesson (three documents once quoted "~8-12" and none
// had checked it). Recomputes to 38 today; changes with the ruling, not with this file.
const TOTAL_RULED_ACCESS_DEFAULTS = Object.values(CANONICAL_POSITION_DEFAULTS).reduce(
  (sum, caps) => sum + caps.length,
  0,
);
import { withOrgPrincipal } from '../../expenses/lib';
import { requireActor } from '../../../lib/session';
import { errorMessage as sharedErrorMessage } from '@/lib/constraint-messages';
import { isPresentable } from '../../../lib/error-shape';
import { redirectWithFlash } from '@/lib/flash';
import { keepTyping } from '@/lib/keep-typing';
import { loadDestructiveTarget, retypeRefusalError } from '@/lib/destructive';
import { retypeMatches } from '@/lib/retype';
import { STORE_EDIT, STORE_EDIT_FIELD_IDS, STORE_OPENING_DATE, STORE_POS_MODE } from './typed-forms';
import { keyFilePresent, posModeStepFor } from './lib';
import { niceDate, posModeConsequence } from './pos-mode-text';
// T-346 Amendment R3.1 — the one date-validity check, never re-derived per call site.
import { daypartsRepo, refuse, storesRepo } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import { isUuid } from '../../menu/lib';

function invalidDateMessage(raw: string): string {
  return `"${raw}" is not a valid date. Use the date picker, or type it as YYYY-MM-DD.`;
}

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * ⭐ **Translation, not validation.** The cash-custody rule lives in the database
 * (`stores_pooling_requires_ceiling_check`); this maps its constraint NAME to a sentence a human can
 * act on. ⛔ Keyed on the constraint name deliberately, so a rename fails loudly here rather than
 * silently falling through to a generic error — and there is no second copy of the rule itself
 * (bible §6.3, `setCashPolicy`'s own precedent).
 *
 * T-343 S5.1d — DEF-448's twin here. Every `AuthorizationError` `authorize` throws already carries
 * the S2/S2b `userMessage`; presentable wins first (the shared function's own step 0, run here so
 * the constraint-name branches below never get a chance to out-guess it). The old two branches —
 * one keyed on the store-scope-refusal shape, one matching any diagnostic with that gate function's
 * own name in front — answered a GENERIC role/scope sentence for every refusal, including ones
 * that were never about `manage_stores` at all (`manage_store_settings`, `stores/service.ts:455`)
 * — deleted, not bypassed. The `setStoreOpeningDate`/`createStore` prefix-strip duplicated the
 * shared function's own step 4, and pre-empted a presentable error whose raw happened to start
 * with the same prefix — deleted too.
 */
function errorMessage(err: unknown): string {
  if (isPresentable(err)) return sharedErrorMessage(err);
  const raw = pgMessageOf(err);
  if (/stores_pooling_requires_ceiling_check/.test(raw)) {
    return 'A store that pools cash must name the ceiling that bounds it. Either set the cadence to daily, or give an unremitted ceiling.';
  }
  if (/stores_unremitted_ceiling_positive_check/.test(raw)) {
    return 'An unremitted ceiling must be a positive amount.';
  }
  if (/stores_org_id_code_unique|duplicate key/.test(raw)) {
    return 'Another store in this organisation already uses that code. Codes are the stable handle and must be unique.';
  }
  return sharedErrorMessage(err);
}

export async function createStoreAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const cadence = str(fd, 'remittanceCadence') || 'daily';
  const ceilingRaw = str(fd, 'unremittedCeiling');
  const openingDate = str(fd, 'openingDate') || null;
  // T-346 Amendment R3.1 — validated here, in human terms, rather than let a malformed string
  // reach `createStore`'s date-typed column as a raw 22007.
  if (openingDate !== null && !storesRepo.isValidDateString(openingDate)) {
    return await redirectWithFlash('/admin/stores', {}, { error: invalidDateMessage(openingDate) });
  }
  let result: Awaited<ReturnType<typeof createStore>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): judged only once the actor holds the gate; capability copied from createStore's first authorize() (manage_stores).
      if (await can(tx, actor, 'manage_stores', {})) assertFieldRules(ADMIN_STORE_CREATE_RULES, fd);
      return createStore(tx, actor, {
        code: str(fd, 'code'),
        name: str(fd, 'name'),
        timezone: str(fd, 'timezone') || undefined,
        stockModel: (str(fd, 'stockModel') || 'single_room') as 'single_room' | 'multi_room',
        remittanceCadence: cadence,
        // ⚠️ Empty string is NOT zero — an unset ceiling is null, and the database decides whether
        // that is legal for this cadence.
        unremittedCeiling: ceilingRaw === '' ? null : ceilingRaw,
        openingDate,
      });
    });
  } catch (err) {
    return await redirectWithFlash('/admin/stores', {}, { error: errorMessage(err) });
  }

  // ⭐ The fan-out is REPORTED, not silent. §C.2's second half is invisible unless someone says it
  // happened — which is precisely how its first half went unnoticed for two weeks (DEF-180).
  // T-336/DEF-413 — the access-defaults seed gets the same treatment: a shortfall here means a
  // hired Cashier can do nothing, and that must not be discoverable only by opening the grid.
  const defaultsMessage =
    result!.missingCanonical.length > 0
      ? ` ⚠️ ${result!.accessDefaultsSeeded} of ${TOTAL_RULED_ACCESS_DEFAULTS} access defaults ` +
        `seeded: canonical position(s) missing — ${result!.missingCanonical.join(', ')}. Run T-335's ` +
        'backfill for this organisation.'
      : ` Access defaults seeded (${result!.accessDefaultsSeeded}/${TOTAL_RULED_ACCESS_DEFAULTS}).`;
  return await redirectWithFlash(
    `/admin/stores/${result!.storeId}`,
    {},
    {
      ok:
        `Store created with its default room, and store scope granted to ${result!.scopedAdminIds.length} ` +
        `admin(s).${defaultsMessage} ⚠️ Nobody can sign in here yet — see the readiness checklist below.`,
    },
  );
}



/**
 * ⭐ T-689 S2. The ONE save of the store record (the "Edit store" form): details and how it keeps stock, all-or-nothing in one
 * transaction. `saveStore` owns no rule; it calls `updateStoreDetails` and `setStoreStockModel` (the rule owners, each gated by
 * `manage_stores`) for the fields that changed. A refusal saves nothing, marks the control, and keeps what was typed.
 *
 * Not in this form, each with its own action: the opening date (a confirm step), the POS mode (a live switch), the charge options.
 */
export async function saveStoreAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const storeId = str(fd, 'storeId');
  const raw = fd.has('stockModel') ? str(fd, 'stockModel') : undefined;
  let message = '';
  try {
    if (raw !== undefined && raw !== 'single_room' && raw !== 'multi_room') {
      throw refuseAtField('stockModel', new Error('Choose either one room or several rooms.'));
    }
    const { changed } = await withOrgPrincipal(actor.orgId, (tx) =>
      saveStore(tx, actor, {
        storeId,
        ...(fd.has('name') ? { name: str(fd, 'name') } : {}),
        ...(fd.has('timezone') ? { timezone: str(fd, 'timezone') } : {}),
        // ⭐ T-229 slice 4 / DEF-208. `''` means "not stated" and CLEARS the column, never the empty string (DEF-087's shape).
        ...(fd.has('address') ? { address: str(fd, 'address') } : {}),
        ...(fd.has('contactNumber') ? { contactNumber: str(fd, 'contactNumber') } : {}),
        ...(fd.has('tinBranchCode') ? { tinBranchCode: str(fd, 'tinBranchCode') } : {}),
        ...(raw !== undefined ? { stockModel: raw as 'single_room' | 'multi_room' } : {}),
        // M1: what the form was OPENED with (hidden `o_*`); the save writes only what the person changed since.
        opened: {
          ...(fd.has('o_name') ? { name: str(fd, 'o_name') } : {}),
          ...(fd.has('o_timezone') ? { timezone: str(fd, 'o_timezone') } : {}),
          ...(fd.has('o_address') ? { address: str(fd, 'o_address') } : {}),
          ...(fd.has('o_contactNumber') ? { contactNumber: str(fd, 'o_contactNumber') } : {}),
          ...(fd.has('o_tinBranchCode') ? { tinBranchCode: str(fd, 'o_tinBranchCode') } : {}),
          ...(fd.has('o_stockModel') && (str(fd, 'o_stockModel') === 'single_room' || str(fd, 'o_stockModel') === 'multi_room') ? { stockModel: str(fd, 'o_stockModel') as 'single_room' | 'multi_room' } : {}),
        },
      }),
    );
    message = changed.length === 0 ? 'Nothing to change.' : `Saved: ${changed.join(', ')}. ⛔ The code is deliberately not editable — it is the stable handle.`;
  } catch (err) {
    const { field, error } = fieldOfRefusal(err);
    return await redirectWithFlash(
      `/admin/stores/${storeId}`,
      {},
      {
        error: errorMessage(error),
        ...(field && field in STORE_EDIT_FIELD_IDS ? { field: STORE_EDIT_FIELD_IDS[field as keyof typeof STORE_EDIT_FIELD_IDS] } : {}),
        typed: keepTyping(fd, STORE_EDIT, storeId, { actorId: actor.personId }),
      },
    );
  }
  return await redirectWithFlash(`/admin/stores/${storeId}`, {}, { ok: message });
}

/**
 * T-346 S1 (DEF-428) / S2 (DEF-427), §3.2 step 3 / R4.5. Moving the opening date can cascade a
 * reversal across every `'store_opening'`-sourced follower asset — `setStoreOpeningDate` itself
 * plans that and refuses once, naming every affected asset, unless `confirmedPlan` carries the token of exactly that plan. The
 * refusal's OWN message (the one thing that names which assets, which months, and how much) is
 * what the in-page confirm step below shows verbatim — never a `window.confirm()`.
 */
export async function setStoreOpeningDateAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const storeId = str(fd, 'storeId');
  const openingDate = str(fd, 'openingDate') || null;
  // The token of the plan the person confirmed (T-368 S2 / DEF-441), resubmitted from the confirm step.
  const confirmedPlan = str(fd, 'confirmedPlan') || undefined;
  // T-346 Amendment R3.1 — same helper as createStoreAction; no second copy of the check.
  if (openingDate !== null && !storesRepo.isValidDateString(openingDate)) {
    // M4: the refusal quotes the typed date; the date rides the flash so the box comes back as typed.
    return await redirectWithFlash(
      `/admin/stores/${storeId}`,
      {},
      {
        error: invalidDateMessage(openingDate),
        typed: keepTyping(fd, STORE_OPENING_DATE, storeId, { actorId: actor.personId }),
      },
    );
  }
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      setStoreOpeningDate(tx, actor, storeId, { openingDate, confirmedPlan }),
    );
  } catch (err) {
    const message = errorMessage(err);
    // "confirm to proceed" is `setStoreOpeningDate`'s own refusal shape (stores/service.ts) — the
    // ONE string this action recognises to show the in-page confirm step instead of a plain error.
    if (message.endsWith('confirm to proceed')) {
      // The consent text names every affected asset; `plan` is a hash of entry ids, so the text cannot be
      // rebuilt from it. Carried whole in the flash cookie, never truncated.
      return await redirectWithFlash(
        `/admin/stores/${storeId}`,
        {},
        {
          confirm: message,
          plan: (err as { planToken?: string }).planToken ?? '',
          keep: { openingDate: openingDate ?? '' },
        },
      );
    }
    return await redirectWithFlash(`/admin/stores/${storeId}`, {}, { error: message, typed: keepTyping(fd, STORE_OPENING_DATE, storeId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(
    `/admin/stores/${storeId}`,
    {},
    { ok: openingDate ? `Opening date set to ${formatBusinessDayLong(openingDate)}.` : 'Opening date cleared.' },
  );
}

/**
 * ⭐ T-533 S1 — switch a store between the old and the new POS, in TWO steps like the opening date, as TWO actions. The server trusts no flag from the form:
 * the second action ALWAYS performs the switch, and what guards it is who the actor is, the field rules and `setStorePosMode`'s own checks.
 *
 * Step 1, `reviewStorePosModeAction`: changes nothing. Admin or super-admin only (a manager is refused here, in words), then it checks the form and answers with
 * a plain sentence saying exactly what would happen, which the page shows as the confirm step.
 * Step 2, `setStorePosModeAction`: authorizes first, checks the form, then calls `setStorePosMode`, which decides who may, the date, an existing sales day, the
 * pre-flight and the roll-back rule, and says why in a sentence. The mode comes from the form, the actor from the session.
 */
export async function reviewStorePosModeAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const storeId = str(fd, 'storeId');
  const here = `/admin/stores/${storeId}`;
  let sentence: string;
  try {
    await withOrgPrincipal(actor.orgId, (tx) => assertMaySwitchStorePosMode(tx, actor));
    assertFieldRules(ADMIN_STORE_POS_MODE_RULES, fd);
    const want = checkModeInput({ mode: str(fd, 'mode'), liveFrom: str(fd, 'liveFrom'), reason: str(fd, 'reason') });
    const step = await posModeStepFor(actor, storeId);
    sentence = posModeConsequence({ mode: want.mode, liveFrom: want.liveFrom, storeName: step.storeName, wasLive: step.wasLive });
  } catch (err) {
    return await redirectWithFlash(here, {}, { error: errorMessage(err), typed: keepTyping(fd, STORE_POS_MODE, storeId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(here, {}, { needsConfirmation: sentence, typed: keepTyping(fd, STORE_POS_MODE, storeId, { actorId: actor.personId }) });
}

export async function setStorePosModeAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const storeId = str(fd, 'storeId');
  const here = `/admin/stores/${storeId}`;
  let done: Awaited<ReturnType<typeof setStorePosMode>>;
  try {
    done = await withOrgPrincipal(actor.orgId, async (tx) => {
      await assertMaySwitchStorePosMode(tx, actor);
      assertFieldRules(ADMIN_STORE_POS_MODE_RULES, fd);
      return setStorePosMode(tx, actor, { storeId, mode: str(fd, 'mode'), liveFrom: str(fd, 'liveFrom'), reason: str(fd, 'reason') }, { keyFilePresent });
    });
  } catch (err) {
    return await redirectWithFlash(here, {}, { error: errorMessage(err), typed: keepTyping(fd, STORE_POS_MODE, storeId, { actorId: actor.personId }) });
  }
  const said = done.mode === 'live' ? `The new POS is live from ${niceDate(done.liveFrom ?? '')}.` : done.mode === 'test' ? 'The new POS is in test mode: no sales day is booked.' : 'The new POS is off.';
  return await redirectWithFlash(here, {}, { ok: done.changed ? said : 'Nothing changed: the store already has that mode.' });
}

export async function deactivateStoreAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const storeId = str(fd, 'storeId');
  try {
    // T-412 Tier R: retype the store's name; the server compares it with the name IT loads.
    const target = await loadDestructiveTarget(actor, 'store', storeId, ['manage_stores']);
    if (!retypeMatches(str(fd, 'confirmName'), target.name ?? '')) throw retypeRefusalError(target.name ?? '');
    await withOrgPrincipal(actor.orgId, (tx) => deactivateStore(tx, actor, storeId));
  } catch (err) {
    return await redirectWithFlash(`/admin/stores/${storeId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(
    `/admin/stores/${storeId}`,
    {},
    { ok: 'Store deactivated. ⛔ Nothing was deleted — its journal entries, attendance and stock remain queryable.' },
  );
}

export async function reactivateStoreAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const storeId = str(fd, 'storeId');
  let result: Awaited<ReturnType<typeof reactivateStore>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, (tx) => reactivateStore(tx, actor, storeId));
  } catch (err) {
    return await redirectWithFlash(`/admin/stores/${storeId}`, {}, { error: errorMessage(err) });
  }
  // ⚠️ Re-fanned deliberately: an admin appointed WHILE this store was inactive has no scope row for
  // it, so reactivating without this leaves the store invisible to them — §C.2's failure in a third
  // costume (T-219's own smoketest saw "3 store(s), not 4, because one is inactive").
  return await redirectWithFlash(
    `/admin/stores/${storeId}`,
    {},
    { ok: `Store reactivated, and store scope re-granted to ${result!.scopedAdminIds.length} admin(s).` },
  );
}

// ---- T-510 S3: lunch and dinner hours (menu dayparts). The gate (`manage_store_settings` at the store) is the domain's. ----

/** Ticked day boxes as numbers (0 = Sunday). A value that is not a whole number goes through as NaN so the domain's own sentence refuses it. */
const daysOf = (fd: FormData): number[] => fd.getAll('days').map((v) => (typeof v === 'string' && /^\d$/.test(v) ? Number(v) : Number.NaN));

/**
 * Where the person came from: the store page (default) or the Hours tab of /menu (`from` = `menu`, or the old `hours`), which keeps the store and the tab in the
 * flash nav. A store id that is not a UUID (a forged or broken form) goes back with a sentence and no store, never a thrown error.
 */
const back = (fd: FormData, storeId: string): { path: string; nav: { store?: string; tab?: string } } => {
  const menu = ['menu', 'hours'].includes(str(fd, 'from'));
  if (!isUuid(storeId)) return { path: menu ? '/menu' : '/admin/stores', nav: menu ? { tab: 'hours' } : {} };
  return menu ? { path: '/menu', nav: { store: storeId, tab: 'hours' } } : { path: `/admin/stores/${storeId}`, nav: {} };
};
const NO_STORE = 'Choose a store.';
const NO_HOURS = 'Choose which hours.';

export async function createDaypartAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const storeId = str(fd, 'storeId');
  const to = back(fd, storeId);
  if (!isUuid(storeId)) return await redirectWithFlash(to.path, to.nav, { error: NO_STORE });
  let canPair = false;
  try {
    canPair = await withOrgPrincipal(actor.orgId, async (tx) => {
      await createDaypart(actor, { storeId, name: str(fd, 'name'), days: daysOf(fd), start: str(fd, 'start'), end: str(fd, 'end') }, tx);
      // Only someone who can pair prices to hours is told to do it (a manager cannot).
      return can(tx, actor, 'pair_menu_dayparts', {});
    });
  } catch (err) {
    return await redirectWithFlash(to.path, to.nav, { error: errorMessage(err) });
  }
  return await redirectWithFlash(to.path, to.nav, {
    ok: canPair ? 'Hours added. Now choose which prices follow them, on the Menu page, Hours tab.' : 'Hours added. A super admin chooses which prices follow them.',
  });
}

export async function updateDaypartAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const storeId = str(fd, 'storeId');
  const to = back(fd, storeId);
  if (!isUuid(storeId)) return await redirectWithFlash(to.path, to.nav, { error: NO_STORE });
  const daypartId = str(fd, 'daypartId');
  if (!isUuid(daypartId)) return await redirectWithFlash(to.path, to.nav, { error: NO_HOURS });
  let wrote = false;
  try {
    ({ wrote } = await withOrgPrincipal(actor.orgId, (tx) =>
      updateDaypart(actor, { id: daypartId, name: str(fd, 'name'), days: daysOf(fd), start: str(fd, 'start'), end: str(fd, 'end') }, tx),
    ));
  } catch (err) {
    return await redirectWithFlash(to.path, to.nav, { error: errorMessage(err) });
  }
  return await redirectWithFlash(to.path, to.nav, { ok: wrote ? 'Hours saved.' : 'Nothing changed.' });
}

/** Retiring is for good (a retired daypart cannot be edited), so the person types its name first, as for a kitchen station. */
export async function retireDaypartAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/admin/stores');
  const storeId = str(fd, 'storeId');
  const to = back(fd, storeId);
  if (!isUuid(storeId)) return await redirectWithFlash(to.path, to.nav, { error: NO_STORE });
  const daypartId = str(fd, 'daypartId');
  if (!isUuid(daypartId)) return await redirectWithFlash(to.path, to.nav, { error: NO_HOURS });
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // The name to retype is the one the SERVER loads, never one from the form. Authorise at the daypart's own store before it is named.
      const daypart = await daypartsRepo.getDaypart(tx, actor.orgId, daypartId);
      if (!daypart) throw refuse(`retireDaypartAction: daypart ${daypartId} does not exist.`, 'Those hours do not exist any more.');
      await authorize(tx, actor, 'manage_store_settings', { storeId: daypart.storeId });
      if (!retypeMatches(str(fd, 'confirmName'), daypart.name)) throw retypeRefusalError(daypart.name);
      await retireDaypart(actor, { id: daypartId }, tx);
    });
  } catch (err) {
    return await redirectWithFlash(to.path, to.nav, { error: errorMessage(err) });
  }
  return await redirectWithFlash(to.path, to.nav, { ok: 'Hours retired.' });
}

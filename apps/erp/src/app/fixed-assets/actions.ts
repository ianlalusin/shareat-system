'use server';

/**
 * Server actions for the fixed-asset screens.
 * docs/tasks/124-fixed-assets-and-depreciation.md §6.
 *
 * Thin adapters: parse `FormData`, call the domain, redirect. **No business rule is
 * re-implemented here** — `createAsset` / `depreciateAsset` / `runDepreciation` / `disposeAsset`
 * own every invariant, including the policy refusal and the salvage-below-cost check.
 *
 * ⭐ **The actor comes from `requireActor()`, never from the form** (T-138, bible §7.1). Nothing
 * here reads a person id out of client input, and `tests/unit/no-client-supplied-actor.test.ts`
 * fails the build if it ever does.
 */
import {
  assertFieldRules,
  createAsset,
  disposeAsset,
  fieldOfRefusal,
  runDepreciation,
  saveAsset,
  type DepreciationInterval,
  type SaveAssetInput,
} from '@shareat/domain';
import { fixedAssetsRepo, type AssetCategory } from '@shareat/db';
import {
  ASSET_CREATE_RULES,
  ASSET_DISPOSE_RULES,
} from '@shareat/domain/field-rules';
import { withOrgPrincipal } from './lib';
import { requireActor } from '../../lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { redirectWithFlash, type Nav } from '@/lib/flash';
import { keepTyping } from '@/lib/keep-typing';
import { ASSET_EDIT, ASSET_EDIT_FIELD_IDS } from './typed-forms';
import { recordingRefusalsFor } from '../expenses/lib';
import { can, verifyAdminApproval } from '@shareat/auth';
import { loadDestructiveTarget, recordApproval } from '@/lib/destructive';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** The store filter the form came from, as a navigation key (the flash helper drops it if it is not a store id). */
function carryNav(fd: FormData): Nav {
  const store = str(fd, 'filterStore');
  return store ? { store } : {};
}

export async function createAssetAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const nav = carryNav(formData);
  let newId: string;

  try {
    const storeId = str(formData, 'storeId');

    const lifeRaw = str(formData, 'usefulLifeMonths');
    const salvageRaw = str(formData, 'salvageValue');
    // T-346 S2 (DEF-427), §3.6 / Amendment R4.6 — the default radio sends NO source at all, so
    // migration 0163's own fill trigger infers 'store_opening' vs 'acquired' at insert time; only
    // an explicit 'acquired' or 'set' choice overrides that (never a fallback to 'acquired' here).
    const inServiceModeRaw = str(formData, 'inServiceMode');
    const inServiceSource: fixedAssetsRepo.InServiceSource | undefined =
      inServiceModeRaw === 'acquired' || inServiceModeRaw === 'set' ? inServiceModeRaw : undefined;

    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440: the same rule set the screen shows. In the action, not in createAsset: the domain has other callers (A6).
      // Judged only once the actor holds the gate: capability copied from createAsset's first authorize() (S9 pattern iii).
      if (await can(tx, actor, 'manage_fixed_assets', {})) assertFieldRules(ASSET_CREATE_RULES, formData);
      return createAsset(tx, actor, {
        storeId,
        name: str(formData, 'name'),
        category: str(formData, 'category') as AssetCategory,
        acquiredOn: str(formData, 'acquiredOn'),
        cost: str(formData, 'cost'),
        // Blank means "use the default" — the domain resolves category default, then 24 months.
        // Sending 0 instead would be a different thing entirely, and it would be refused.
        // T-374 S5 / DEF-584 — raw: the domain parses it after `authorize()` (`Number('0x10')` was 16).
        usefulLifeMonths: lifeRaw === '' ? null : lifeRaw,
        salvageValue: salvageRaw === '' ? null : salvageRaw,
        interval: (str(formData, 'interval') || 'monthly') as DepreciationInterval,
        notes: str(formData, 'notes') || null,
        inServiceSource,
        inServiceOn: inServiceSource === 'set' ? str(formData, 'inServiceOn') : undefined,
      });
    });
    newId = result.id;
  } catch (err) {
    return await redirectWithFlash('/fixed-assets/new', nav, { error: errorMessage(err) });
  }

  return await redirectWithFlash(`/fixed-assets/${newId}`, nav);
}

/**
 * ⭐ T-689 S2. The ONE save of the asset record (the "Edit asset" form): depreciation terms and when it goes into service,
 * all-or-nothing in one transaction. `saveAsset` owns no rule; it calls `updateAssetTerms` and `setAssetInService` (the rule owners,
 * each gated by `manage_fixed_assets`) for the parts that changed. A refusal saves nothing, marks the control, keeps what was typed.
 *
 * ⭐ This still CLEARS `needsReview` (the flag's whole definition: a person looked at the terms): `saveAsset` calls the terms owner
 * whenever a terms field changed OR the asset is still marked "needs review".
 *
 * ⭐ T-346 S2 (DEF-427) confirm step. When the new start date would reverse posted depreciation, `setAssetInService` refuses with
 * its OWN "...confirm to proceed" sentence and a plan token. That refusal rolls the terms back too (nothing is saved); the page shows
 * the sentence in a banner and reopens the form with what was typed, now carrying `confirmedPlan`; pressing Save again IS the
 * confirmation and applies terms and date together. Dispose stays its own action.
 */
export async function saveAssetAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const assetId = str(formData, 'assetId');
  const nav = carryNav(formData);
  const confirmedPlan = str(formData, 'confirmedPlan') || undefined;
  const input: SaveAssetInput = { assetId };
  if (formData.has('usefulLifeMonths')) {
    input.terms = {
      name: str(formData, 'name'),
      category: str(formData, 'category'),
      usefulLifeMonths: str(formData, 'usefulLifeMonths'),
      interval: str(formData, 'interval'),
      salvageValue: str(formData, 'salvageValue') || null,
      notes: str(formData, 'notes') || null,
    };
  }
  if (formData.has('mode')) {
    const mode = str(formData, 'mode');
    input.inService = {
      mode: mode === 'acquired' || mode === 'store_opening' || mode === 'set' ? mode : '',
      inServiceOn: str(formData, 'inServiceOn'),
      reason: str(formData, 'reason'),
      confirmedPlan,
    };
  }

  // M1: what the form was OPENED with (hidden `o_*`); the save writes only what the person changed since.
  const has = (k: string) => formData.has(k);
  const opened: NonNullable<SaveAssetInput['opened']> = {};
  const ot: Partial<NonNullable<SaveAssetInput['terms']>> = {};
  if (has('o_name')) ot.name = str(formData, 'o_name');
  if (has('o_category')) ot.category = str(formData, 'o_category');
  if (has('o_usefulLifeMonths')) ot.usefulLifeMonths = str(formData, 'o_usefulLifeMonths');
  if (has('o_interval')) ot.interval = str(formData, 'o_interval');
  if (has('o_salvageValue')) ot.salvageValue = str(formData, 'o_salvageValue') || null;
  if (has('o_notes')) ot.notes = str(formData, 'o_notes') || null;
  if (Object.keys(ot).length > 0) opened.terms = ot;
  if (has('o_mode')) opened.inService = { mode: str(formData, 'o_mode'), inServiceOn: str(formData, 'o_inServiceOn') };
  if (Object.keys(opened).length > 0) input.opened = opened;

  let message = '';
  try {
    const { changed } = await withOrgPrincipal(actor.orgId, async (tx) => {
      // The screen's own rules for the terms boxes are judged by `updateAssetTerms` itself, after its gate; the in-service boxes by
      // `saveAsset`, only when that part changes. Nothing is judged here (T-440 S9 (iii)).
      return saveAsset(tx, actor, input);
    });
    message = changed.length === 0 ? 'Nothing to change.' : `Saved: ${changed.join(', ')}.`;
  } catch (err) {
    const { field, error } = fieldOfRefusal(err);
    const text = errorMessage(error);
    const typed = keepTyping(formData, ASSET_EDIT, assetId, { actorId: actor.personId });
    // "confirm to proceed" is `setAssetInService`'s own refusal shape (in-service.ts), the ONE string this action recognises to show
    // the confirm checkpoint. Its text names the entries and amounts it will reverse, so it rides the flash cookie whole.
    if (text.endsWith('confirm to proceed')) {
      const plan = (error as { planToken?: string }).planToken ?? '';
      return await redirectWithFlash(`/fixed-assets/${assetId}`, nav, { confirm: text, plan, field: ASSET_EDIT_FIELD_IDS.inServiceMode, typed });
    }
    return await redirectWithFlash(`/fixed-assets/${assetId}`, nav, {
      error: text,
      ...(field && field in ASSET_EDIT_FIELD_IDS ? { field: ASSET_EDIT_FIELD_IDS[field as keyof typeof ASSET_EDIT_FIELD_IDS] } : {}),
      typed,
    });
  }

  return await redirectWithFlash(`/fixed-assets/${assetId}`, nav, { ok: message });
}

export async function disposeAssetAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const assetId = str(formData, 'assetId');
  const nav = carryNav(formData);

  try {
    // T-412 Tier P: an administrator's PIN, verified on the server against the RECORD's store.
    const target = await loadDestructiveTarget(actor, 'fixed_asset', assetId, ['manage_fixed_assets']);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId, pin: str(formData, 'adminPin'), capability: 'manage_fixed_assets' });
    assertFieldRules(ASSET_DISPOSE_RULES, formData);
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await disposeAsset(tx, actor, {
        assetId,
        disposedOn: str(formData, 'disposedOn'),
        reason: str(formData, 'reason'),
      });
      await recordApproval(tx, actor, approval, { capability: 'manage_fixed_assets', entityType: 'fixed_asset', entityId: assetId, storeId: target.storeId });
    });
  } catch (err) {
    return await redirectWithFlash(`/fixed-assets/${assetId}`, nav, { error: errorMessage(err) });
  }

  return await redirectWithFlash(`/fixed-assets/${assetId}`, nav, { ok: 'disposed' });
}

/**
 * Run depreciation for the whole org, through a chosen period.
 *
 * ⚠️ `null` transaction, deliberately — each asset gets its own, so one asset failing (a missed
 * month in a closed period) does not roll back every asset that succeeded. Re-running is always
 * safe: already-posted periods no-op on their idempotency key.
 */
export async function runDepreciationAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const nav = carryNav(formData);
  const through = str(formData, 'through');

  let summary: string;
  let failedCount = 0;
  try {
    if (!/^\d{4}-\d{2}$/.test(through)) {
      throw new Error('Choose a month to run depreciation through.');
    }
    const result = await recordingRefusalsFor(actor.orgId, () => runDepreciation(null, actor, { through }));
    const created = result.posted.filter((p) => p.created).length;
    summary = `${created} posted, ${result.posted.length - created} already done, ${result.skipped} not due`;
    if (result.skippedClosed > 0) {
      // Owed, not "not due": the month is closed, so it is booked from the missed-months list instead.
      summary += ` — ${result.skippedClosed} ${result.skippedClosed === 1 ? 'month falls' : 'months fall'} in a closed month. Book ${result.skippedClosed === 1 ? 'it' : 'them'} from Findings (missed months).`;
    }
    if (result.failed.length > 0) {
      // Surfaced, never swallowed — "a missed period surfaces as a finding, not silence".
      failedCount = result.failed.length;
      summary += ` — ${result.failed.length} failed: ${result.failed
        .map((f) => `${f.assetName} (${f.error})`)
        .join('; ')}`;
    }
  } catch (err) {
    return await redirectWithFlash('/fixed-assets', nav, { error: errorMessage(err) });
  }

  return await redirectWithFlash('/fixed-assets', nav, { ran: summary, failed: String(failedCount) });
}

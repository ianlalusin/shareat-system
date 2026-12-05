/**
 * T-689 S2 - the fixed asset's ONE save ("Edit asset": depreciation terms + when it goes into service). Thin on purpose: it owns no
 * rule. It loads the asset, compares each submitted field with what is stored, and calls the EXISTING rule owner only for a part that
 * changed, in the caller's transaction (domain functions take a `tx`, never open one - T-398 S2), so a refusal anywhere rolls the
 * whole save back.
 *
 * Gate: `updateAssetTerms` and `setAssetInService` both `authorize(manage_fixed_assets)`; this function calls the same `authorize` up
 * front so a person without it is refused even when nothing changed.
 *
 * Order: 1 terms, then 2 in-service. The in-service plan (which posted depreciation a new start date would reverse) is computed from
 * the asset's useful life, interval and salvage value, so the terms must already be the new ones when it is planned. If the plan needs
 * the person's confirmation, `setAssetInService` refuses with its own "...confirm to proceed" sentence (and `planToken`); that throw
 * rolls back the terms too, and the same Save, resubmitted with `confirmedPlan`, applies both.
 *
 * "Changed": a terms field differs from the stored one. The in-service part is "changed" only when the person chose a start option
 * (`mode` present and not blank) that differs from the stored source, or chose `set` with a different date. The form is drawn with the
 * stored source selected (a HELD asset - no in-service date yet - is source `store_opening`), so saving only terms posts the same
 * mode back and never puts the asset into service by accident; a blank mode is treated the same way (keep as it is).
 * An asset still marked "needs review" always takes the terms call: Save on its terms is the person confirming them.
 */
import { authorize, type Actor } from '@shareat/auth';
import { fixedAssetsRepo, type Tx } from '@shareat/db';
import { ASSET_EDIT_SERVICE_RULES, ASSET_IN_SERVICE_RULES, ASSET_TERMS_RULES } from '../field-rules/fixed-assets';
import { assertFieldRules } from '../shared/field-rules-assert';
import { refuseAtField } from '../shared/field-refusal';
import { gone } from '../shared/refusal';
import { setAssetInService } from './in-service';
import { updateAssetTerms, type UpdateAssetTermsInput } from './terms';

export interface SaveAssetInput {
  assetId: string;
  /** The terms group, whole (the form carries all six). Absent when it was not on the form. */
  terms?: UpdateAssetTermsInput;
  inService?: {
    /** Blank / absent = keep as it is. */
    mode?: 'acquired' | 'store_opening' | 'set' | '';
    inServiceOn?: string;
    reason: string;
    confirmedPlan?: string;
  };
}

/** The control keys a refusal can name. */
export type SaveAssetField = 'name' | 'category' | 'usefulLifeMonths' | 'interval' | 'salvageValue' | 'inServiceMode' | 'inServiceOn' | 'reason';

function termsFieldOf(err: unknown): SaveAssetField {
  const raw = err instanceof Error ? `${err.message} ${(err as { userMessage?: string }).userMessage ?? ''}`.toLowerCase() : '';
  if (raw.includes('salvage')) return 'salvageValue';
  if (raw.includes('useful life') || raw.includes('usefullifemonths')) return 'usefulLifeMonths';
  if (raw.includes('interval')) return 'interval';
  if (raw.includes('category')) return 'category';
  return 'name';
}

function sameNumber(a: string | null, b: string | null): boolean {
  const x = (a ?? '').trim();
  const y = (b ?? '').trim();
  if (x === y) return true;
  const nx = Number(x === '' ? '0' : x);
  const ny = Number(y === '' ? '0' : y);
  return Number.isFinite(nx) && Number.isFinite(ny) && nx === ny && (x === '') === (y === '');
}

export async function saveAsset(tx: Tx, actor: Actor, input: SaveAssetInput): Promise<{ changed: string[] }> {
  await authorize(tx, actor, 'manage_fixed_assets', {});
  // The screen's own field rules (T-440 S9 (iii)), judged right after the gate and before any lookup, as each rule owner does: a bad
  // box is refused in the rule's words even before the asset is read. (`updateAssetTerms` judges the same terms rules again.)
  if (input.terms) {
    try {
      assertFieldRules(ASSET_TERMS_RULES, { name: input.terms.name, usefulLifeMonths: input.terms.usefulLifeMonths, salvageValue: input.terms.salvageValue });
    } catch (err) {
      throw refuseAtField(termsFieldOf(err), err);
    }
  }
  if (input.inService) {
    try {
      assertFieldRules(ASSET_EDIT_SERVICE_RULES, { inServiceOn: input.inService.inServiceOn ?? '', reason: input.inService.reason });
    } catch (err) {
      throw refuseAtField(err instanceof Error && err.message.includes('inServiceOn') ? 'inServiceOn' : 'reason', err);
    }
  }
  const asset = await fixedAssetsRepo.getByIdForUpdate(tx, actor.orgId, input.assetId);
  if (!asset) throw gone(`saveAsset: asset ${input.assetId} does not exist.`, 'asset');
  const changed: string[] = [];

  // 1. Terms (manage_fixed_assets, enforced by updateAssetTerms).
  const t = input.terms;
  if (t) {
    const termsChanged: string[] = [];
    if (t.name.trim() !== asset.name) termsChanged.push('Name');
    if (t.category !== asset.category) termsChanged.push('Category');
    if (t.usefulLifeMonths.trim() !== String(asset.usefulLifeMonths)) termsChanged.push('Useful life');
    if (t.interval !== asset.interval) termsChanged.push('Interval');
    if (!sameNumber(t.salvageValue, asset.salvageValue)) termsChanged.push('Salvage value');
    if ((t.notes ?? '') !== (asset.notes ?? '')) termsChanged.push('Notes');
    if (termsChanged.length > 0 || asset.needsReview) {
      try {
        await updateAssetTerms(tx, actor, input.assetId, t);
      } catch (err) {
        throw refuseAtField(termsFieldOf(err), err);
      }
      changed.push(...termsChanged);
    }
  }

  // 2. In service (manage_fixed_assets, enforced by setAssetInService; it also plans the reversal the person must confirm).
  const s = input.inService;
  if (s && s.mode) {
    const dateChanged = s.mode === 'set' && (s.inServiceOn ?? '') !== (asset.inServiceOn ?? '');
    if (s.mode !== asset.inServiceSource || dateChanged) {
      try {
        assertFieldRules(ASSET_IN_SERVICE_RULES, { inServiceOn: s.mode === 'set' ? (s.inServiceOn ?? '') : '', reason: s.reason });
      } catch (err) {
        throw refuseAtField(err instanceof Error && err.message.includes('inServiceOn') ? 'inServiceOn' : 'reason', err);
      }
      try {
        await setAssetInService(tx, actor, input.assetId, {
          mode: s.mode,
          inServiceOn: s.mode === 'set' ? s.inServiceOn : undefined,
          reason: s.reason,
          confirmedPlan: s.confirmedPlan,
        });
      } catch (err) {
        throw refuseAtField(s.mode === 'set' && /date/i.test(err instanceof Error ? err.message : '') ? 'inServiceOn' : 'inServiceMode', err);
      }
      changed.push('In service');
    }
  }
  return { changed };
}

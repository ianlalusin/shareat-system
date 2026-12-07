/**
 * T-389 (DEF-617): the fixed-asset forms that keep what was typed after a refused save. Not a `'use server'` file, so
 * the page and the actions import the same definitions. Only user-editable controls: never assetId, filterStore or
 * confirmedPlan. The two forms share the asset id as their record and carry DIFFERENT form keys, so a refusal of one
 * never reopens the other.
 */
import { defineTypedForm } from '@/lib/keep-typing';

/**
 * T-689 S2: the one "Edit asset" form (depreciation terms + when it goes into service). The record is the asset id. Only the
 * plain-error and confirm branches keep typing; never assetId, filterStore or confirmedPlan.
 */
export const ASSET_EDIT = defineTypedForm({
  form: 'asset.edit',
  fields: ['name', 'category', 'usefulLifeMonths', 'interval', 'salvageValue', 'notes', 'mode', 'inServiceOn', 'reason'],
});

/** The id of the control a refusal marks and focuses, per field `saveAsset` can name. Must match `^[a-z0-9-]{1,40}$`. */
export const ASSET_EDIT_FIELD_IDS = {
  name: 'asset-name',
  category: 'asset-category',
  usefulLifeMonths: 'asset-life',
  interval: 'asset-interval',
  salvageValue: 'asset-salvage',
  inServiceMode: 'asset-in-service-mode',
  inServiceOn: 'asset-in-service-on',
  reason: 'asset-reason',
} as const;

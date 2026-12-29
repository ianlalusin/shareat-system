/**
 * T-727 / T-389: the customer-app forms keep what was typed after a refused save. Not a 'use server' file, so the page and the actions import one definition.
 * The record is the banner id; never a hidden id.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const DINER_STORE_SWITCH_EDIT = defineTypedForm({
  form: 'dinerApp.storeSwitch',
  fields: ['enabled'],
});

export const DINER_REVIEW_LINK_EDIT = defineTypedForm({
  form: 'dinerApp.reviewLink',
  fields: ['url'],
});

export const DINER_BANNER_EDIT = defineTypedForm({
  form: 'dinerBanner.edit',
  fields: ['imageFileId', 'imageRemoved', 'clickBehavior', 'linkUrl', 'sortOrder', 'active'],
});

/** T-741 S1: the store's lobby check-in record. The record is the store id. */
export const LOBBY_SETTINGS_EDIT = defineTypedForm({
  form: 'lobby.settings',
  fields: ['enabled', 'paused', 'maxLiveEntries', 'birthdayEnabled', 'claimsEnabled', 'checkinsPerIpHour', 'entryTtlHours', 'partyMax'],
});

/**
 * Single source of truth for "does this branch have a live menu page".
 *
 * A branch is eligible only when it both declares a POS storeId AND the
 * build-time fetch (scripts/fetch-store-packages.mjs) actually produced
 * generated package data for its slug. Every call site that decides whether
 * to show a menu link/card/route must use this instead of re-deriving the
 * condition, so they can't drift apart (see final whole-branch review,
 * 2026-08-12).
 *
 * @param {{ slug: string; data: { storeId?: string | null } }} branch
 * @param {Record<string, unknown> | null | undefined} storePackagesData
 * @returns {boolean}
 */
export function hasMenuPage(branch, storePackagesData) {
  const slug = branch.slug ?? (typeof branch.id === 'string' ? branch.id.replace(/\.md$/, '') : undefined);
  return !!branch.data.storeId && !!(storePackagesData && slug && storePackagesData[slug]);
}

/**
 * T-778 WO-3 — public website read-only domain module: live stores, online shop menu,
 * store-channel package price feed, and server-authoritative order quote.
 */
export { haversineKm, isStoreOpenNow, isWithinRadiusKm, manilaMinutesOf, parseTimeMinutes, type StoreOpenInput } from './hours';
export { filterLiveSiteStores, isStoreLiveOnDate, listSiteStores, toPublicSiteStore, type PublicSiteStore } from './stores';
export {
  buildShopMenuFromProjection,
  loadSiteShopMenu,
  shopConfigFromStore,
  type SiteShopCategory,
  type SiteShopConfig,
  type SiteShopItem,
  type SiteShopMenu,
  type SiteShopOption,
  type SiteShopOptionGroup,
  type SiteShopVariant,
} from './shop-menu';
export {
  buildPackagesFeedFromProjection,
  loadSitePackagesFeed,
  type SitePackageEntry,
  type SitePackagesFeed,
  type SitePackageVariant,
} from './packages-feed';
export {
  priceQuoteFromShopMenu,
  quoteSiteOrder,
  type SiteFulfilment,
  type SitePricedLine,
  type SitePricedOption,
  type SiteQuoteInput,
  type SiteQuoteLineInput,
  type SiteQuoteResult,
  type StoreCoordinates,
} from './quote';

/**
 * T-778 WO-3 — public website read-only domain module: live stores, online shop menu,
 * store-channel package price feed, and server-authoritative order quote.
 */
export { haversineKm, isStoreOpenNow, isWithinRadiusKm, manilaMinutesOf, parseTimeMinutes, type StoreOpenInput } from './hours';
export { filterLiveSiteStores, isStoreLiveOnDate, listSiteStores, toPublicSiteStore, type PublicSiteStore } from './stores';
export {
  buildShopMenuFromProjection,
  loadSiteMenuSource,
  loadSiteShopMenu,
  shopConfigFromStore,
  siteShopMenuAt,
  type SiteMenuSource,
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
  sitePackagesFeedOf,
  type SitePackageEntry,
  type SitePackageHours,
  type SitePackagesFeed,
  type SitePackageVariant,
} from './packages-feed';
export {
  priceQuoteFromShopMenu,
  quoteSiteOrder,
  siteStoreCoords,
  type SiteFulfilment,
  type SitePricedLine,
  type SitePricedOption,
  type SiteQuoteInput,
  type SiteQuoteLineInput,
  type SiteQuoteResult,
  type StoreCoordinates,
} from './quote';
export { EXPIRED_SENTENCE, SiteRefusal } from './checkout-token';
export {
  getOnlineSettings,
  listOnlineShopRows,
  setOnlineSettings,
  ONLINE_SETTINGS_DEFAULTS,
  ONLINE_SETTINGS_KEYS,
  ONLINE_SETTINGS_STALE,
  ONLINE_WALLET_KEYS,
  type OnlineSettings,
  type OnlineSettingsKey,
  type OnlineSettingsView,
  type OnlineShopRow,
} from './settings';
export { placeSiteOrder, type PlaceSiteOrderInput, type PlaceSiteOrderResult } from './place-order';
export { signSiteMenuPhoto } from './menu-photo';
export { getSiteOrderStatus, type SiteOrderStatusInput } from './status';
export { listMySiteOrders, type MySiteOrdersInput } from './my-orders';
export { runSiteOrderExpiryJob, type SiteOrderExpiryResult } from './expire';
export { runSiteOrderContactClearJob, type SiteOrderContactClearResult } from './clear-contacts';
export {
  acceptSiteOrder,
  confirmWalletPayment,
  listOpenSiteOrders,
  markHandedOver,
  markOutForDelivery,
  onlineTillFacts,
  // `markReady` is the commissary's name in the package barrel.
  markReady as markSiteOrderReady,
  rejectOrCancelSiteOrder,
  unconfirmWalletPayment,
  type SiteOrderActionInput,
} from './staff';

export type LatLng = { lat: number; lng: number };
export type StorefrontStore = {
  id: string;
  name: string;
  address?: string;
  geo: LatLng | null;
  deliveryRadiusKm?: number;
  pickupRadiusKm?: number;
  deliveryEnabled?: boolean;
  pickupEnabled?: boolean;
  /** v2 branch with no deliveryRadiusKm delivers at any distance (v1 treats empty as delivery off). */
  unlimitedDeliveryRadius?: boolean;
  backend?: "v1" | "v2";
  storeCode?: string | null;
};
export type RankedStore = StorefrontStore & { distanceKm: number; deliverable: boolean; pickupable: boolean };

/** Great-circle distance in km between two coordinates. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * All stores with distance from the buyer, nearest first; flags delivery and
 * pickup eligibility. Delivery on v1 requires an explicit, positive deliveryRadiusKm
 * (0/absent = delivery off). A v2 branch with no delivery limit sets `unlimitedDeliveryRadius`
 * so it delivers at any distance, and a v2 branch without coordinates (`geo: null`) is listed
 * without a distance and is not blocked by one. Pickup radius is opt-in the other way — 0/absent
 * means unlimited distance.
 */
export function rankStores(stores: StorefrontStore[], buyer: LatLng): RankedStore[] {
  return stores
    .map((s) => {
      const hasGeo = !!s.geo && Number.isFinite(s.geo.lat) && Number.isFinite(s.geo.lng);
      const distanceKm = hasGeo ? haversineKm(buyer, s.geo!) : NaN;
      const deliveryRadius = Number(s.deliveryRadiusKm) || 0;
      const pickupRadius = Number(s.pickupRadiusKm) || 0;
      const deliverable =
        s.deliveryEnabled !== false &&
        (s.unlimitedDeliveryRadius === true || (hasGeo && deliveryRadius > 0 && distanceKm <= deliveryRadius));
      const pickupable =
        s.pickupEnabled !== false &&
        (!hasGeo || pickupRadius <= 0 || distanceKm <= pickupRadius);
      return { ...s, distanceKm, deliverable, pickupable };
    })
    .sort((a, b) => {
      const aFin = Number.isFinite(a.distanceKm);
      const bFin = Number.isFinite(b.distanceKm);
      if (aFin && bFin) return a.distanceKm - b.distanceKm;
      if (aFin) return -1;
      if (bFin) return 1;
      return 0;
    });
}

/** Stores that can deliver to the buyer (radius covers them), nearest first. */
export function deliverableStores(stores: StorefrontStore[], buyer: LatLng): RankedStore[] {
  return rankStores(stores, buyer).filter((s) => s.deliverable);
}

/** Stores close enough for the buyer to pick up from, nearest first. */
export function pickupableStores(stores: StorefrontStore[], buyer: LatLng): RankedStore[] {
  return rankStores(stores, buyer).filter((s) => s.pickupable);
}

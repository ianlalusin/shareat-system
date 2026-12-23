export type LatLng = { lat: number; lng: number };
export type StorefrontStore = {
  id: string;
  name: string;
  address?: string;
  geo: LatLng;
  deliveryRadiusKm?: number;
  pickupRadiusKm?: number;
  deliveryEnabled?: boolean;
  pickupEnabled?: boolean;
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
 * pickup eligibility. Delivery requires an explicit, positive deliveryRadiusKm
 * (0/absent = delivery off). Pickup radius is opt-in the other way — 0/absent
 * means unlimited distance, so stores that haven't set one keep today's
 * unfiltered pickup behavior.
 */
export function rankStores(stores: StorefrontStore[], buyer: LatLng): RankedStore[] {
  return stores
    .map((s) => {
      const distanceKm = haversineKm(buyer, s.geo);
      const deliveryRadius = Number(s.deliveryRadiusKm) || 0;
      const pickupRadius = Number(s.pickupRadiusKm) || 0;
      const deliverable = s.deliveryEnabled !== false && deliveryRadius > 0 && distanceKm <= deliveryRadius;
      const pickupable = s.pickupEnabled !== false && (pickupRadius <= 0 || distanceKm <= pickupRadius);
      return { ...s, distanceKm, deliverable, pickupable };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

/** Stores that can deliver to the buyer (radius covers them), nearest first. */
export function deliverableStores(stores: StorefrontStore[], buyer: LatLng): RankedStore[] {
  return rankStores(stores, buyer).filter((s) => s.deliverable);
}

/** Stores close enough for the buyer to pick up from, nearest first. */
export function pickupableStores(stores: StorefrontStore[], buyer: LatLng): RankedStore[] {
  return rankStores(stores, buyer).filter((s) => s.pickupable);
}

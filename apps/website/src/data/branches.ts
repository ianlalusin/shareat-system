// Branch facts, kept in one place so every page tells the same story.
// Source: the branch records in the original Shareat Website repo (hours, address,
// geo, socials). The Lipa number is the branch line Ian confirmed for the public site.

export interface Branch {
  slug: string;
  name: string;
  shortName: string;
  format: string;
  tagline: string;
  /** Does this branch serve the unlimited (unli) grill? */
  unli: boolean;
  dineIn?: string;
  daily?: string;
  delivery?: string;
  address: string;
  locality: string;
  region: string;
  postalCode: string;
  mapUrl: string;
  /** Omitted while a branch's pin is unconfirmed (schema skips geo rather than guessing). */
  geo?: { lat: number; lng: number };
  /** Display format, e.g. "0968 231 1015" */
  phone?: string;
  phoneHref?: string;
  messenger?: string;
  facebookPage?: string;
  instagram?: string;
  features: string[];
  /** A heads-up locals need before they travel. */
  note?: string;
  blurb: string;
  /** Search-snippet description, kept under 160 characters. */
  metaDescription: string;
  /** Cheapest unli per-head price, for the "from ₱" line. */
  priceFrom?: number;
  /** Restaurant schema opening hours, "HH:MM". */
  opens?: string;
  closes?: string;
  order: number;
}

export const BRANCHES: Branch[] = [
  {
    slug: "lipa",
    name: "SharEat Lipa",
    shortName: "Lipa",
    format: "Unlimited samgyupsal · dine-in",
    tagline: "The flagship. Open latest, with delivery from breakfast hours.",
    unli: true,
    dineIn: "9:00 AM – 12:00 MN",
    delivery: "7:30 AM – 11:00 PM (Grab / Foodpanda)",
    address: "Calle Arzobispado, Purok 6, San Carlos, Lipa City, Batangas",
    locality: "Lipa City",
    region: "Batangas",
    postalCode: "4217",
    mapUrl: "https://maps.app.goo.gl/wruqDQFkyFp7z7Ng9",
    geo: { lat: 13.9467282, lng: 121.1477217 },
    phone: "0968 231 1015",
    phoneHref: "tel:+639682311015",
    messenger: "https://m.me/shareatlipa",
    facebookPage: "https://www.facebook.com/shareatlipa",
    instagram: "https://www.instagram.com/shareatlipa",
    features: ["Dine-in", "Delivery (Grab / Foodpanda)", "Take-out sets"],
    blurb:
      "The original branch and the one open latest, from 9 AM to midnight. It also has the biggest dining floor, so walk-ins are easy even when you're a large group.",
    metaDescription:
      "Unli samgyupsal in San Carlos, Lipa City, open 9 AM to 12 MN. Prices from ₱298 per head, with address, phone, delivery and directions.",
    priceFrom: 298,
    opens: "09:00",
    closes: "23:59",
    order: 1,
  },
  {
    slug: "malvar",
    name: "SharEat Malvar",
    shortName: "Malvar",
    format: "Unlimited samgyupsal · dine-in + VIP room",
    tagline: "The party branch: unlimited samgyupsal plus a VIP karaoke room.",
    unli: true,
    dineIn: "12:00 NN – 10:00 PM",
    delivery: "10:00 AM – 10:00 PM (Grab / Foodpanda)",
    address: "Santiago, Malvar, Batangas",
    locality: "Malvar",
    region: "Batangas",
    postalCode: "4233",
    mapUrl: "https://maps.app.goo.gl/bxuxWT2ipKMCBZ7c7",
    geo: { lat: 14.0139392, lng: 121.164603 },
    phone: "0908 759 2365",
    phoneHref: "tel:+639087592365",
    messenger: "https://m.me/shareatmalvar",
    facebookPage: "https://www.facebook.com/shareatmalvar",
    features: ["Dine-in", "VIP karaoke room", "Delivery (Grab / Foodpanda)"],
    blurb:
      "More space and a private VIP karaoke room. This is where birthdays, reunions and office parties happen. If you're ten or more, it's the easiest branch for a group.",
    metaDescription:
      "Unli samgyupsal in Santiago, Malvar, open 12 NN to 10 PM. Prices from ₱298 per head, plus the VIP karaoke room, delivery and directions.",
    priceFrom: 298,
    opens: "12:00",
    closes: "22:00",
    order: 2,
  },
  {
    slug: "davao",
    name: "SharEat Davao",
    shortName: "Davao",
    format: "Unlimited samgyupsal · dine-in",
    tagline: "The Mindanao branch. Open twelve hours a day.",
    unli: true,
    dineIn: "11:00 AM – 11:00 PM",
    delivery: "11:00 AM – 11:00 PM (Grab / Foodpanda)",
    address: "Matina-Aplaya, Davao City",
    locality: "Davao City",
    region: "Davao del Sur",
    postalCode: "8000",
    mapUrl: "https://maps.app.goo.gl/425kcbcuxYPubtVv7",
    geo: { lat: 7.0489227, lng: 125.5665962 },
    messenger: "https://m.me/shareatdavao",
    facebookPage: "https://www.facebook.com/shareatdavao",
    features: ["Dine-in", "Delivery (Grab / Foodpanda)"],
    blurb:
      "SharEat Davao sits in Matina-Aplaya. Same unli sets as the Batangas branches but with its own prices, including a cheaper Pork Premium at lunch.",
    metaDescription:
      "Unli samgyupsal in Matina-Aplaya, Davao City, open 11 AM to 11 PM. Prices from ₱258 per head, with the full menu, phone and directions.",
    note: "No walk-in phone line is listed right now. Messenger is the fastest way to reach the branch.",
    priceFrom: 258,
    opens: "11:00",
    closes: "23:00",
    order: 4,
  },
  {
    slug: "padre-garcia",
    name: "SharEat Padre Garcia",
    shortName: "Padre Garcia",
    format: "Unlimited samgyupsal · dine-in",
    tagline: "The newest branch, opening December 2026.",
    unli: true,
    dineIn: "Hours to be announced",
    address: "Poblacion, Padre Garcia, Batangas",
    locality: "Padre Garcia",
    region: "Batangas",
    postalCode: "4224",
    mapUrl: "https://www.google.com/maps/search/?api=1&query=Poblacion%2C+Padre+Garcia%2C+Batangas",
    features: ["Dine-in", "Take-out sets"],
    blurb:
      "The newest SharEat, in Poblacion, Padre Garcia. Full unli grill and the whole menu, the same format as Lipa and Malvar. Opening hours are still being finalised.",
    metaDescription:
      "SharEat Padre Garcia in Poblacion, Batangas is opening soon with the full unli samgyupsal grill. Hours to be announced; follow us on Facebook.",
    note: "Follow the branch on Facebook for the opening update and the first-week promos.",
    order: 3,
  },
].sort((a, b) => a.order - b.order);

export const branchBySlug = (slug: string) => BRANCHES.find((b) => b.slug === slug);

export const UNLI_BRANCHES = BRANCHES.filter((b) => b.unli);

// Structured data for local search. One Organisation, one Restaurant per branch,
// FAQ + breadcrumbs where they belong.
import { BRANCHES, type Branch } from "../data/branches";
import { MENUS, TAKEOUT_SETS, allBundles } from "../data/menu";
import { openingHoursSpecification, parseHours, toE164 } from "./hours";

export const SITE_URL = "https://shareat.net";
export const ORG_ID = `${SITE_URL}/#organization`;
export const WEBSITE_ID = `${SITE_URL}/#website`;

// The month the prices were last checked against the POS. Printed on the menu
// page and passed to schema as dateModified, so both stay in step.
export const PRICES_UPDATED = "2026-10-25";
export const PRICES_UPDATED_LABEL = "October 2026";

// Firebase Hosting runs with trailingSlash:false, so /menu/ 301s to /menu. Canonicals, schema urls and
// the sitemap therefore use the slash-less form (the root stays "/").
export const absoluteUrl = (path: string) => {
  const url = new URL(path, SITE_URL);
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
};

const SAME_AS = [
  "https://www.facebook.com/shareatlipa",
  "https://www.facebook.com/shareatmalvar",
  "https://www.facebook.com/shareatdavao",
  "https://www.instagram.com/shareatlipa",
];

export function organizationJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": ORG_ID,
    name: "SharEat OPC",
    alternateName: ["SharEat", "SharEat Samgyupsal"],
    url: SITE_URL,
    logo: absoluteUrl("/logo-icon-512.png"),
    description:
      "Unlimited samgyupsal (Korean BBQ) restaurant group with branches in Lipa City, Malvar, Padre Garcia and Davao City, Philippines.",
    email: "admin@shareat.net",
    telephone: "+639682311015",
    foundingDate: "2022",
    areaServed: ["Lipa City", "Malvar", "Davao City", "Batangas"],
    address: {
      "@type": "PostalAddress",
      streetAddress: "Calle Arzobispado, Purok 6, San Carlos",
      addressLocality: "Lipa City",
      addressRegion: "Batangas",
      postalCode: "4217",
      addressCountry: "PH",
    },
    contactPoint: {
      "@type": "ContactPoint",
      contactType: "customer service",
      telephone: "+639682311015",
      email: "admin@shareat.net",
      areaServed: "PH",
      availableLanguage: ["en", "fil"],
    },
    sameAs: SAME_AS,
  };
}

// The site itself, so assistants and search engines can attach the pages to
// one entity instead of guessing from the domain.
export function websiteJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": WEBSITE_ID,
    url: SITE_URL,
    name: "SharEat",
    inLanguage: "en-PH",
    publisher: { "@id": ORG_ID },
  };
}

export function breadcrumbJsonLd(items: Array<{ name: string; url: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

type ListItem = { name: string; url: string; description?: string };
export function itemListJsonLd(items: ListItem[]): Record<string, unknown>;
export function itemListJsonLd(name: string, items: ListItem[]): Record<string, unknown>;
export function itemListJsonLd(nameOrItems: string | ListItem[], maybeItems?: ListItem[]) {
  const name = typeof nameOrItems === "string" ? nameOrItems : undefined;
  const items = typeof nameOrItems === "string" ? (maybeItems ?? []) : nameOrItems;
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    ...(name ? { name } : {}),
    numberOfItems: items.length,
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      url: item.url,
      ...(item.description ? { description: item.description } : {}),
    })),
  };
}

export function faqJsonLd(items: Array<{ question: string; answer: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}

export function restaurantJsonLd(branch: Branch) {
  const hours = parseHours(branch.dineIn ?? branch.daily);
  const menu = MENUS.find((m) => m.slug === branch.slug);
  return {
    "@context": "https://schema.org",
    "@type": "Restaurant",
    "@id": absoluteUrl(`/branches/${branch.slug}/#location`),
    name: branch.name,
    description: `${branch.tagline} ${branch.address}.`,
    url: absoluteUrl(`/branches/${branch.slug}/`),
    image: absoluteUrl("/og-default.jpg"),
    telephone: toE164(branch.phone),
    servesCuisine: ["Korean BBQ", "Samgyupsal", "Korean"],
    priceRange: "₱₱",
    currenciesAccepted: "PHP",
    address: {
      "@type": "PostalAddress",
      streetAddress: branch.address,
      addressLocality: branch.locality,
      addressRegion: branch.region,
      postalCode: branch.postalCode,
      addressCountry: "PH",
    },
    ...(branch.geo
      ? { geo: { "@type": "GeoCoordinates", latitude: branch.geo.lat, longitude: branch.geo.lng } }
      : {}),
    openingHoursSpecification: hours ? [openingHoursSpecification(hours)] : undefined,
    hasMenu: menu ? absoluteUrl(`/menu/#${branch.slug}`) : undefined,
    parentOrganization: { "@id": ORG_ID },
    sameAs: [branch.facebookPage, branch.instagram].filter(Boolean),
    hasMap: branch.mapUrl,
  };
}

export function allRestaurantsJsonLd() {
  return BRANCHES.map((b) => restaurantJsonLd(b));
}

const offerJsonLd = (price: number | null, label: string) =>
  price === null
    ? null
    : {
        "@type": "Offer",
        name: label,
        price,
        priceCurrency: "PHP",
        availability: "https://schema.org/InStock",
      };

// Per-head unli prices as a real Menu, so "how much is unli samgyupsal" style
// answers can be read straight off the page instead of being estimated.
export function menuJsonLd(branch: Branch) {
  const menu = MENUS.find((m) => m.slug === branch.slug);
  if (!menu || menu.rows.length === 0) return null;

  return {
    "@context": "https://schema.org",
    "@type": "Menu",
    "@id": absoluteUrl(`/menu/#${branch.slug}-menu`),
    name: `${branch.name} unli menu`,
    inLanguage: "en-PH",
    dateModified: PRICES_UPDATED,
    hasMenuSection: [
      {
        "@type": "MenuSection",
        name: "Unli samgyupsal, per head",
        description:
          "Unlimited meat, lettuce, sides, rice and house dips for as long as you are seated.",
        hasMenuItem: menu.rows.map((row) => {
          const offers =
            row.lunch === row.dinner
              ? [offerJsonLd(row.dinner ?? row.lunch, "Per head")]
              : [offerJsonLd(row.lunch, "Lunch"), offerJsonLd(row.dinner, "Dinner")];
          return {
            "@type": "MenuItem",
            name: row.name,
            description: row.note ? `${row.meats}. ${row.note}.` : `${row.meats}, unlimited.`,
            offers: offers.filter(Boolean),
          };
        }),
      },
    ],
  };
}

// Take-out sets and group bundles, so "how much for 10 people" style answers
// can be read off the page instead of estimated. Data mirrors menu.ts.
export function takeoutAndBundlesJsonLd() {
  const takeoutItems = TAKEOUT_SETS.map((set) => ({
    "@type": "MenuItem",
    name: set.name,
    description: `${set.pax}. Includes ${set.contents.join("; ")}.`,
    offers: [offerJsonLd(set.price, "Take-out set")].filter(Boolean),
  }));

  const bundleItems = allBundles().map((bundle) => ({
    "@type": "MenuItem",
    name: bundle.name,
    description: `${bundle.includes}. Up to ${bundle.cap} pax, extra guest ₱${bundle.extra}. ${
      bundle.slug === "malvar" && /^vip/i.test(bundle.name)
        ? "Malvar only."
        : "Lipa and Malvar, dine-in."
    }`,
    offers: [offerJsonLd(bundle.price, "Whole group")].filter(Boolean),
  }));

  return {
    "@context": "https://schema.org",
    "@type": "Menu",
    "@id": absoluteUrl("/menu/#takeout-bundles"),
    name: "SharEat take-out sets and bundles",
    inLanguage: "en-PH",
    dateModified: PRICES_UPDATED,
    hasMenuSection: [
      {
        "@type": "MenuSection",
        name: "Take-out sets, grill at home",
        description:
          "Five sets from ₱1,111 to ₱5,555 for 3 to 25 pax. Set Three and up need a day's notice.",
        hasMenuItem: takeoutItems,
      },
      {
        "@type": "MenuSection",
        name: "Group bundles and VIP rooms",
        description:
          "One price for the whole table. Bundles are Lipa and Malvar dine-in; VIP rooms are Malvar only.",
        hasMenuItem: bundleItems,
      },
    ],
  };
}

export function allMenusJsonLd() {
  return BRANCHES.map((branch) => menuJsonLd(branch)).filter(
    (menu): menu is NonNullable<ReturnType<typeof menuJsonLd>> => menu !== null,
  );
}

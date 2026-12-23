export interface PromoSummary {
  id: string;
  kicker: string;
  title: string;
  lead: string;
  facts: string[];
  tone: "brand" | "sand" | "gold";
}

export const PROMOS: PromoSummary[] = [
  {
    id: "birthday",
    kicker: "All year · every unli branch",
    title: "Birthday Sharelebrator",
    lead: "Every guest at the table takes 10% off the celebrant's set. Ten guests and their set is free.",
    facts: [
      "Bring an ID with the same birth month",
      "The discount is on the celebrant's set only",
      "Lipa, Malvar and Davao; Padre Garcia when it opens",
    ],
    tone: "brand",
  },
  {
    id: "bundles",
    kicker: "Lipa and Malvar · dine-in",
    title: "Barkada and Squad Bundle",
    lead: "One price for the whole table: unli grill, FREE 1.5L Coke and Kimbap.",
    facts: [
      "Barkada for up to 5 pax, Squad for up to 10",
      "Extra guest ₱398 per head",
      "Dine-in only, one promo per table",
    ],
    tone: "sand",
  },
  {
    id: "vip",
    kicker: "Malvar only · VIP karaoke",
    title: "Your own room, your own mic",
    lead: "Private room with unli tawanan, kantahan at kwentuhan. Let's Sharelebrate.",
    facts: [
      "One VIP room, three packages, each covering the first 5 guests",
      "Extra guest ₱450 – ₱499 per head",
      "Best for birthdays, reunions and office parties",
    ],
    tone: "gold",
  },
];

/** Seasonal (Sept to Dec): shown only while the ber-christmas season is on. */
export const CHRISTMAS_PROMO = {
  id: "christmas-party",
  kicker: "Christmas season · Lipa and Malvar",
  title: "Christmas parties, one price for the table",
  lead: "Squad Bundle for ten, or the VIP room at Malvar for the ones who want their own mic. December tables go early, so reserve before the group chat decides.",
};

// ------------------------------------------------------------------------------
// The promo copy below is shown on /promos AND given to the website chat AI
// (scripts/sync-ai-data.mjs --site -> functions/ai/data/site-pages.json), so the
// page and the assistant read one source. Customer-facing words only.

import type { Faq } from "./faq";

/** How a customer claims any promo (the /promos header). */
export const PROMOS_HOW_TO_CLAIM =
  "No code, no app, no sign-up. Tell the counter before the bill, or say it when you message to reserve.";

/** The full birthday mechanic as the /promos #birthday section shows it. */
export const BIRTHDAY_PROMO = {
  kicker: "All year · every unli branch",
  title: "Birthday Sharelebrator",
  lead: "Every guest at the table takes 10% off the birthday celebrant's set. Ten guests, and their set is free.",
  steps: [
    {
      title: "The birthday month has to match",
      body: "It has to be the same month as your dine-in date. Bring an ID.",
    },
    {
      title: "10% per guest",
      body: "Every guest at the table takes 10% off their set. Ten guests and it's free. With more than one celebrant, the discount is shared equally: 5 guests and 2 celebrants is 50% in total, 25% off each celebrant's set.",
    },
    {
      title: "Say it before the bill",
      body: "Tell the cashier before you pay. Dine-in unli sets only, one promo per table, and everyone else covers their own set.",
    },
  ],
  example:
    "Six guests, and the celebrant's Triple Feast set at ₱388: 6 × 10% = 60% off, so their set comes down to ₱155. The unli set still applies.",
  finePrint:
    "Dine-in unli sets only, one promo per table, and it can't be combined with a bundle or another discount. The discount applies to the celebrant's set; everyone else still pays for their own. More than one celebrant at the table? The discount is shared equally between them: 5 guests and 2 celebrants is 50% in total, so 25% off each celebrant's set.",
  notValidAt: "Valid at Lipa, Malvar and Davao. Padre Garcia joins the promo when it opens.",
};

/** House rules for the Barkada and Squad bundles (the /promos #bundles list). */
export const BUNDLE_RULES = [
  "Dine-in only at Lipa and Malvar, no take-out or delivery.",
  "One promo per table, so not with the birthday discount.",
  "The bundle is the price for the whole table, not per person.",
  "The cashier confirms it before billing.",
];

/** The Malvar VIP karaoke room (the /promos #vip section). */
export const VIP_ROOM = {
  kicker: "SharEat Malvar only",
  lead: "Private room with unli tawanan, kantahan at kwentuhan. Let's Sharelebrate.",
  bookingNote: "Weekends and December book up, so message ahead. The VIP room is dine-in only and follows branch hours",
  whoFor: [
    { title: "Birthdays", body: "it has its own door, so nobody has to be shy about the videoke." },
    { title: "Barkada and reunions", body: "one table, one bill, no splitting." },
    { title: "Office parties", body: "the VIP room is one private room; extra guests pay per head on top of the package." },
  ],
  birthdayNote:
    "The birthday Sharelebrator promo can't be combined with the VIP room price. Pick whichever is cheaper for your group.",
};

/** The birthday calculator's caveat: the meter is an illustration, the cashier is final. */
export const BIRTHDAY_CALCULATOR_NOTE =
  "Discount may vary. The computation shown is not final; the cashier confirms the amount before billing.";

/** Seasonal points shown under CHRISTMAS_PROMO while the ber-christmas season is on. */
export const CHRISTMAS_POINTS = [
  "Squad Bundle seats 10: unli grill, three Cokes and two Kimbap on one bill.",
  "The Malvar VIP room gives the party its own space and its own mic.",
  "Eating at home for Noche Buena? The smaller Grill at Home sets can go same-day.",
];

/**
 * Christmas Sharelebration sets: early-bird promo (Ian, 19 Nov 2026). One source for the banner,
 * /christmas and the promos card. `endsAt` is the end of 15 Dec 2026 in Manila: the pages stop
 * rendering the promo after it at build time, and a tiny inline script hides it in the browser
 * for visitors who load a page built before that.
 */
export const CHRISTMAS_EARLY_BIRD = {
  headline: "Reserve your Christmas Sharelebration set and get a free meat upgrade",
  terms: "Reserve by Dec 15 · Delivery or pick-up Dec 20–24 · Lipa & Malvar",
  endsAt: "2026-12-16T00:00:00+08:00",
  reserveBy: "15 December 2026",
  window: "20–24 December 2026",
  payment: "Pay at least 50% (up to full) by e-wallet or bank transfer.",
  smallSets: "Sets One and Two: +250g pork free. Delivery fee ₱100–₱200.",
  bigSets: "Sets Three to Five: +250g pork and +250g beef free, plus free delivery.",
  farAddresses:
    "Far addresses: delivery is available and the fee depends on distance. Pick-up still gets the free meat.",
  branches: "SharEat Lipa and SharEat Malvar",
  phones: [
    { label: "0968 231 1015", href: "tel:+639682311015" },
    { label: "(043) 772 0208", href: "tel:+63437720208" },
  ],
  /** The reservation form lives on the menu page (anchor assumed; the form is built separately). */
  formHref: "/menu#reserve-set",
};

export const earlyBirdOn = () => Date.now() < Date.parse(CHRISTMAS_EARLY_BIRD.endsAt);

export const CHRISTMAS_SET_FAQS: Faq[] = [
  {
    question: "Until when can I reserve a Christmas set?",
    answer: "Reserve from now until 15 December 2026 to get the free meat upgrade.",
  },
  {
    question: "When do I get my set?",
    answer: "Delivery or pick-up is on 20–24 December 2026, at SharEat Lipa or SharEat Malvar.",
  },
  {
    question: "How much do I pay to reserve?",
    answer: "At least 50% of your set, up to the full amount, by e-wallet or bank transfer.",
  },
  {
    question: "What is the free meat upgrade?",
    answer:
      "Sets One and Two get +250g pork free. Sets Three to Five get +250g pork and +250g beef free.",
  },
  {
    question: "How much is delivery?",
    answer:
      "Sets One and Two: ₱100–₱200. Sets Three to Five: free delivery. For far addresses, the fee depends on distance. Pick-up is available and still gets the free meat.",
  },
];

export const CHRISTMAS_FAQS: Faq[] = [
  {
    question: "Can we have a Christmas party at SharEat?",
    answer:
      "Yes. Reserve for your group and pick the Squad Bundle for up to 10 pax, or book the VIP karaoke room at SharEat Malvar for a private party. For offices and families bigger than a table, our catering brings the grill to you.",
  },
  {
    question: "Is there a Noche Buena option?",
    answer:
      "Grill at Home take-out sets (₱1,111 to ₱5,555, 3 to 25 pax) come with meats, sides and our own recipe dips, ready to grill at home. Order ahead at any branch; sets for 8 pax and up need a day's notice.",
  },
];

export const PROMO_FAQS: Faq[] = [
  {
    question: "How do I avail of a promo?",
    answer:
      "No form, no code. Tell the cashier before the bill, or mention it when you message us. The discount is applied at the counter.",
  },
  {
    question: "Can I combine the birthday promo and a bundle?",
    answer:
      "No. One promo per table. Pick whichever saves more, usually the bundle if there are five or more of you.",
  },
  {
    question: "Is the bundle cheaper than ordering per head?",
    answer:
      "Not always, and we would rather say so. A bundle works out to about what our top set costs per head; what you are getting is the free Coke and Kimbap and one bill. If your table orders the cheaper sets, per head comes out lower. Ask the cashier which is cheaper for your group before billing.",
  },
  {
    question: "Is there a promo in Davao?",
    answer:
      "The birthday Sharelebrator promo is valid at every unli branch, Davao included. Barkada, Squad and the VIP rooms are dine-in only at Lipa and Malvar.",
  },
];

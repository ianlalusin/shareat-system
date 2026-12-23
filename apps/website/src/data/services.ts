// Catering and K-Streat copy. Shown on /services and /about AND given to the
// website chat AI (scripts/sync-ai-data.mjs --site -> functions/ai/data/site-pages.json),
// so the pages and the assistant read one source. Customer-facing words only.

export const CATERING = {
  title: "SharEat Catering",
  headline: "We bring the grill to your event.",
  lead: "Korean cuisine catering for weddings, corporate launches, birthdays, reunions and private sharelebrations. We bring the grill setup, meat, sides and staff, and the party energy that comes with it.",
  includes: [
    { title: "Meat we cut ourselves", body: "We cut our own meat, portioned for your headcount." },
    { title: "Our own-recipe dips", body: "SharEat's house-made dips, our own recipes." },
    { title: "Twelve sides", body: "Lettuce, kimchi and more, laid out for the whole table." },
    { title: "Grill setup and staff", body: "We bring the setup and the people. You take care of the guests." },
  ],
  howToBook:
    "send us the date, headcount and venue. Pricing depends on pax and menu, and we tailor every package to the headcount, venue and vibe. We've catered launches like Decagon and AMA, and we'll confirm the service area (Lipa and Batangas) with your inquiry.",
  /** The shorter card on /about. */
  aboutSummary:
    "Korean cuisine catering for birthdays, reunions and corporate events. We bring the grill setup, meat, sides and staff, and you take care of the guests.",
  aboutPricing:
    "Pricing depends on pax and menu. It's fastest if you already have a date and headcount, and we'll confirm the service area with your inquiry.",
};

export const KSTREAT = {
  title: "K-Streat by SharEat",
  place: "San Francisco Night Market",
  headline: "K-Streat by SharEat: Korean street food, on wheels.",
  lead: "Our foodtrailer at the San Francisco Night Market, along the San Francisco–Bawi bypass road. Korean street snacks built around the cheese-pulling 10-yen coin pancake you've seen in every Seoul reel.",
  spirit: "Different format, same SharEat spirit: handmade, generous, and built to be shared.",
  flagship:
    "The one everybody orders. Crisp outside, cheese pulling apart in the middle, gone in three bites.",
  facts: [
    { label: "Format", value: "Walk-up counter, no reservations" },
    { label: "Hours", value: "Night market hours. Check the Facebook page before you go" },
    { label: "Events", value: "For event bookings, message the SharEat page" },
  ],
  /** The shorter card on /about. */
  aboutSummary:
    "Korean street food from a foodtrailer: smaller, faster, built for the street. The 10-yen coin pancake is the flagship, alongside other snacks that suit the night.",
  aboutFacts: [
    "Walk-up counter, no reservations",
    "Night market hours: check the Facebook page before you go",
    "For event bookings, message the SharEat page",
  ],
};

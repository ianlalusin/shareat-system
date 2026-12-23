// Delivery ordering links.
//
// GRABFOOD_ORDER_URL is the combined GrabFood SmartLink covering every SharEat
// branch — opening it launches GrabFood with a store dropdown. It's the
// fallback for any branch whose individual store link isn't known yet.
export const GRABFOOD_ORDER_URL = "https://r.grab.com/o/VFjMju6b";

// Per-branch GrabFood store links, keyed by branch slug. A branch with its own
// entry links straight to that store; branches without one fall back to
// GRABFOOD_ORDER_URL. IDs confirmed by opening each merchant deep link:
//   lipa   -> 2-C3NCGYVUDACXTT  (SharEat Lipa – San Carlos)
//   malvar -> 2-C66DCCKUNEBKJE  (SharEat – Malvar)
// Still unmapped (add here once identified): 2-C6XHBACCL4N1JA,
// 2-C25KHGJFKGEUSA, 2-C25KHGJFJ7VXLA (davao, banay-banay, + a duplicate).
export const GRABFOOD_STORE_URLS: Record<string, string> = {
  lipa: "https://applink.grab.com/open?screenType=GRABFOOD&merchantIDs=2-C3NCGYVUDACXTT",
  malvar: "https://applink.grab.com/open?screenType=GRABFOOD&merchantIDs=2-C66DCCKUNEBKJE",
};

// Resolve the best GrabFood link for a branch slug: its own store link if known,
// otherwise the combined dropdown.
export const grabFoodUrlFor = (slug?: string): string =>
  (slug && GRABFOOD_STORE_URLS[slug]) || GRABFOOD_ORDER_URL;

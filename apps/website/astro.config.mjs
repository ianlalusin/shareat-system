// @ts-check
import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import sitemap from "@astrojs/sitemap";
import { loadEnv } from "vite";

const env = { ...loadEnv(process.env.NODE_ENV ?? "production", process.cwd(), "PUBLIC_"), ...process.env };
const BUILD_DATE = new Date().toISOString().slice(0, 10);
// Keep in step with PRICES_UPDATED in src/lib/seo.ts (price pages change when prices do).
const PRICES_UPDATED = "2026-10-25";

export default defineConfig({
  site: "https://shareat.net",
  output: "static",
  // Old v1 URLs. Firebase Hosting serves the real 301s (see firebase.json "redirects");
  // these keep the same mapping working in `astro dev` and `astro preview`.
  redirects: Object.fromEntries([
    ["/locations", "/branches"],
    ...["lipa", "malvar", "davao", "banay-banay"].flatMap((slug) => [
      [`/locations/${slug}`, `/branches/${slug}`],
      [`/menu/${slug}`, `/menu#${slug}`],
    ]),
  ]),
  integrations: [
    sitemap({
      // Firebase Hosting runs with trailingSlash:false, so list the slash-less URL that
      // actually answers 200 (the canonical tag uses the same form).
      serialize(item) {
        item.url = item.url.replace(/^(https?:\/\/[^/]+\/.+?)\/$/, "$1");
        const path = new URL(item.url).pathname;
        item.lastmod = /^\/(menu|branches|promos|grill-at-home)(\/|$)/.test(path) ? PRICES_UPDATED : BUILD_DATE;
        return item;
      },
      // /shop itself stays in; its checkout/order/orders subpages are noindex.
      filter: (page) =>
        !page.includes("/admin") &&
        !/^\/shop\/(checkout|order|orders)(\/|$)/.test(new URL(page).pathname) &&
        // Same flags the pages use: when off they render "Coming soon" + noindex.
        !(env.PUBLIC_SHOP_ENABLED !== "true" && /^\/shop\/?$/.test(new URL(page).pathname)) &&
        !(env.PUBLIC_RESERVATIONS_ENABLED !== "true" && /^\/reserve\/?$/.test(new URL(page).pathname)),
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
  build: {
    assets: "_assets",
    inlineStylesheets: "auto",
  },
});

# @shareat/website

The SharEat public multi-branch website (`shareat.net`), built with Astro and Tailwind CSS.
Copied from the old site on 2026-12; the original is read-only.

- **Port:** 9007 (`astro dev --port 9007` / `astro preview --port 9007`, bible §8 — ports are never shared).
- **Build:** `npm run build -w @shareat/website` (static, into `dist/`; no v1 key). First, `prebuild` (`scripts/fetch-site-packages.mjs`) reads v2 package prices into `src/data/.generated/store-packages.json` for the branches that have a `storeCode`, when `PUBLIC_SITE_API_BASE` is set. Otherwise, or when the read fails, the committed file is used as it is.
- **Prices are fixed when the site is built:** a new price needs a new build. A price window the page can use is named Lunch or Dinner; a package with no hours is all-day.
- **v1 or v2:** `src/lib/site-api.ts` picks the backend per branch (not wired into the pages yet).
- **Tests:** `npm test -w @shareat/website` (runs `node --test "tests/*.test.mjs"`).
- **Hosting:** `firebase.json` carries only the `hosting` config (redirects, headers, rewrites) so v1 branches keep working while stores migrate; Ian publishes the site himself.
- **Online order data:** the ERP permanently blanks a customer's contact details on orders unchanged for more than `online.retention_days` days (90 by default). Notes written for the kitchen are copied onto the bill at Accept and stay, so the notes box must ask for food notes only.
- **Boundary:** Must never import from another app (`tests/unit/app-boundaries.test.ts`).
- **Environment:** Variable names only are documented in `.env.example`. Never commit `.env` or secret files.

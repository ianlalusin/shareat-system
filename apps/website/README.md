# @shareat/website

The SharEat public multi-branch website (`shareat.net`), built with Astro and Tailwind CSS.
Copied from the old site on 2026-12; the original is read-only.

- **Port:** 9007 (`astro dev --port 9007` / `astro preview --port 9007`, bible §8 — ports are never shared).
- **Build:** `npm run build -w @shareat/website` (builds statically into `dist/` using the committed fallback price feed `src/data/.generated/store-packages.json`, with no v1 key or `prebuild` fetch).
- **Tests:** `npm test -w @shareat/website` (runs `node --test "tests/*.test.mjs"`).
- **Hosting:** `firebase.json` carries only the `hosting` config (redirects, headers, rewrites) so v1 branches keep working while stores migrate; Ian publishes the site himself.
- **Online order data:** the ERP permanently blanks a customer's contact details on orders unchanged for more than `online.retention_days` days (90 by default). Notes written for the kitchen are copied onto the bill at Accept and stay, so the notes box must ask for food notes only.
- **Boundary:** Must never import from another app (`tests/unit/app-boundaries.test.ts`).
- **Environment:** Variable names only are documented in `.env.example`. Never commit `.env` or secret files.

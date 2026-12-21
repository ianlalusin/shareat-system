# T-756 — Customer app: the four browser-safety headers (audit S-10, DEF-1048)

**Status (21 Dec 2026):** shipped, PR #612. **Earlier:** specced 19 Dec 2026 (BOSS). **Model:** Sonnet builder. **Migration:** none. **Size:** one config block and one test.

## The gap
`apps/customer/next.config.mjs` has no `headers()`. Sign-up, sign-in and card redemption on `order.shareat.net` can be put inside
another site's frame (clickjacking), and there is no HSTS. DEF-845 fixed this for the ERP only (`apps/erp/next.config.js`, the
`headers()` block and `poweredByHeader: false`).

## The change
In `apps/customer/next.config.mjs`, for the SERVER build only:

- `poweredByHeader: false`
- `async headers()` returning one rule, `source: '/(.*)'`, with exactly the ERP's four:
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `Strict-Transport-Security: max-age=31536000` (no `includeSubDomains`, no preload, same reason as DEF-845).

The config has two build modes (`BUILD_TARGET=capacitor` is a static export for the Android APK). A static export cannot serve
headers, so add the block only when `cap` is false, in the same spread style the file already uses for `output`. Read
`node_modules/next/dist/docs/` for `headers` before writing: this is not the Next.js you know.

No Content-Security-Policy in this task (it needs testing against the inline scripts; same ruling as DEF-845). Do not touch
`docs/ops/provision.sh` or the Caddy block: the app sets the headers, as the ERP does.

## Rulings
- Copy the ERP's values exactly; do not invent a shared helper for four lines.
- Nothing frames the customer app today (checked: no `<iframe` in the Website, ERP or customer sources), so `DENY` breaks nothing.

## Tests
One unit test in `apps/customer/src/lib/__tests__/` (or beside the existing config-level guards) that imports the config and asserts:
1. server build: `headers()` returns the four keys with the values above for `/(.*)`, and `poweredByHeader === false`;
2. `BUILD_TARGET=capacitor`: no `headers` key (and `output === 'export'` still).
Show it red before the change (fail-before), green after.

## Gates
`npx tsc --noEmit -p apps/customer`; the customer unit tests; a production build of `apps/customer` in BOTH modes (server and
`BUILD_TARGET=capacitor`) must finish with no new warning about headers.

## Done outputs
Branch `fix/t756-customer-headers`, one commit; register row DEF-1048 (`fixed`, T-756); the fail-before and pass-after lines; both
build results. Not verified by the builder: the live response headers on `order.shareat.net` (BOSS checks with `curl -I` after deploy).

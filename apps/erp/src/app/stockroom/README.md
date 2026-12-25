# /stockroom — the stockroom phone (T-785 S3)

A linked phone that counts goods waiting in Receiving into a room. Spec: `docs/tasks/785-wo-24-stockroom-phone-in.md`.

Parent blueprint: [up one directory](../README.md).

## Interface

- [page.tsx](./page.tsx) — `/stockroom`. [Stockroom.tsx](./Stockroom.tsx) — the screen. [actions.ts](./actions.ts) — sign in, tap, Confirm (`putAway`), sign out. [lib.ts](./lib.ts) — who is signed in.
- `layout.tsx` names `public/stockroom.webmanifest` (home screen icon, full screen).

## Invariants

- The session lives in its own cookie and its `sessions.device_id` starts `stockroom:`. `resolveActor` refuses it, so it opens no other page or action; `proxy.ts` sends that browser back here. It is never counted as a cashier session.
- Every read and write needs the stockroom cookie, the phone's own cookie with the Stockroom switch on, and `put_away_stock`.
- The browser is given names and units. No recorded number, cost or price.
- 5 minutes without a tap ends it (the server slides `expires_at`, at most 12 hours). Typed numbers stay for the same person and are cleared for another.
- The same Confirm sent again keeps its request id, so a lost reply moves the goods once.

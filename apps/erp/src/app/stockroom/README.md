# /stockroom — the stockroom phone (T-785 S3, S4)

A linked phone that counts goods waiting in Receiving into a room (In) and takes goods out of a room (Out). Specs: `docs/tasks/785-wo-24-stockroom-phone-in.md`, `docs/tasks/785-wo-25-stockroom-phone-out.md`.

Parent blueprint: [up one directory](../README.md).

## Interface

- [page.tsx](./page.tsx) — `/stockroom`. [Stockroom.tsx](./Stockroom.tsx) — the screen and In. [Out.tsx](./Out.tsx) — Out. [parts.tsx](./parts.tsx) — what both use: item search, quantity row, confirm window, request id. [actions.ts](./actions.ts) — sign in, tap, Confirm (`putAway`, `takeOut`), sign out. [lib.ts](./lib.ts) — who is signed in.
- `layout.tsx` names `public/stockroom.webmanifest` (home screen icon, full screen).

## Invariants

- The session lives in its own cookie and its `sessions.device_id` starts `stockroom:`. `resolveActor` refuses it, so it opens no other page or action; `proxy.ts` sends that browser back here. It is never counted as a cashier session.
- Every read and write needs the stockroom cookie, the phone's own cookie with the Stockroom switch on, and `put_away_stock`.
- The browser is given names, units, which items each room holds and what the person may do. No recorded number, cost or price. An amount is told only when more is asked for than the room holds or than a delivery can still take back.
- Out calls what the big screen calls: Move `transferNow`, Used and Waste `saveUsageDraft` (a manager posts), Return `recordReturn`. A reason is offered and accepted only with its right.
- 5 minutes without a tap ends it (the server slides `expires_at`, at most 12 hours). Typed numbers stay for the same person and are cleared for another.
- The same Confirm sent again keeps its request id, so a lost reply records once. Out remembers the id in the audit log (`stock.taken_out`).

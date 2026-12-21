# T-757 — Customer app abuse limits (audit S-06, S-07, S-08, S-12, S-13; DEF-1044, 1045, 1046, 1050, 1051)

**Status (21 Dec 2026):** shipped, PR #615. **Earlier:** specced 20 Dec 2026 (BOSS); design approved by AUDIT the same day, amendment B is folded in; amendment A was weighed and not taken (see ruling 3). **Model:** Sonnet builder. **Migration:** none.
**Rule kept:** a whole restaurant shares one Wi-Fi address, so no limit may let one phone lock its neighbours out.

## Facts (origin/main 2261c20a3)
- All customer-app limiters are in-memory and per process (`apps/customer/src/server/diner/limits.ts`, `server/lobby/rate-limit.ts`).
  The address is `x-real-ip` only, set by Caddy (`docs/ops/provision.sh:172`). `addressBucket` (rate-limit.ts:202) folds IPv6 to its /64.
- S-06: typed-code and QR joins share `join()` (`server/diner/handlers.ts:57-81`). Line 68 refuses when the address has 40 wrong tries in
  10 minutes, BEFORE it looks at the join, so a QR join with a good signed link is refused too.
- S-07: `handleCheckIn` (`server/lobby/handlers.ts:71-123`) has no limiter before `withLobbyPrincipal`; `checkIn` then locks the store row
  (`packages/domain/src/lobby/checkin.ts:97`). The address hash is `hmacHex(secret, ip)` on the RAW address (handlers.ts:106), so every
  address in one IPv6 /64 counts as a new one. `checkins_per_ip_hour` is a store setting (default 5, 1 to 50).
- S-08: `lobby_dev` and `diner_dev` are accepted by shape only (`lobby/cookie.ts:33-44`, `diner/cookies.ts:28-31`); the per-device limiter
  (`lobbyDeviceAllowed`, 60 a minute) is keyed on the cookie's hash, so a new cookie value is a new bucket.
- S-12: `admit` (`packages/domain/src/diner/join.ts:55-62`) gives a new seat to every unknown device hash until `billedHeads` is reached.
- S-13: `handleBillRequest`, `handleBill`, `handleServiceSend`, `handleServiceList` (`server/diner/service-handlers.ts`) have no limiter.
  A request/cancel loop writes a service row and two audit rows each turn.

## Rulings (BOSS, security default; Ian or AUDIT may amend)
1. **S-06: a good QR link is never refused for other people's wrong tries.** In `join()`, a QR join whose token verified skips
   `wrongTries().blocked(...)`: BOTH the address block and the per-code block (someone hammering one table's code must not lock that
   table's real QR joins). The "token verified" decision is made in the handler BEFORE line 68, with the same verify function the domain
   uses (`verifyJoinToken`), never a looser parse (AUDIT amendment B). A forged QR link is still counted and still refused. For a typed code the address block stays (40 in 10
   minutes), but its sentence becomes the existing pause sentence, which tells the diner what to do: "Joining by code is paused for a few
   minutes. Scan the QR on your table slip, or ask a server." The per-code block keeps "Too many tries…".
2. **S-07: a brake before the lock, and IPv6 counted by network.**
   a. `handleCheckIn` first asks a new in-memory limiter keyed on `addressBucket(ip)`: `LOBBY_CHECKIN_ATTEMPT_LIMIT = 30` per 60 s
      (`packages/core/src/lobby-limits.ts`), before the cookie branch and before any database call. Refusal: the lobby family's existing
      too-many answer (429). Honest worst case is two requests per party, so 15 parties a minute from one address pass.
   b. The check-in address hash becomes `hmacHex(secret, addressBucket(ip))`. Known effect: every stored hash changes once, so the
      per-address hour count starts from zero at deploy. Accepted.
   c. `checkins_per_ip_hour` stays a store setting. Its field in `apps/erp/src/app/settings/customer-app/LobbySection.tsx` (label
      "Check-ins from one network, an hour") already has the hint "A whole number from 1 to 50. Guests on one Wi-Fi share a network."
      EXTEND that hint, do not add a second line; it becomes: "A whole number from 1 to 50. Guests on one Wi-Fi or one mobile carrier
      share a network, so set this higher at a busy store." Keep the word "network". No default change (that needs a migration and
      would not touch existing rows). Ian's ruling 20 Dec (relayed by AUDIT, to confirm): 20 at every lobby store, set by him on this screen.
3. **S-08: a new cookie buys nothing past the address.** Every lobby route that uses `ownerKey` (the per-device limiter) first asks an
   address-bucket limiter: `LOBBY_DEVICE_ADDRESS_LIMIT = 1200` per 60 s. Sizing: a waiting phone polls ONE route every 10 s
   (`LOBBY_POLL_MS`; the wait screen polls `/me`, the birthday and discount screens poll their own), so 60 waiting phones (the default
   lobby cap) are 360 a minute and 200 phones still fit. Cookies are NOT signed: the server hands a fresh cookie to anyone who asks, so a
   signature would not stop rotation. `// shortcut: address cap, not device proof; upgrade if a lobby is run above 100 phones on one address`.
   **AUDIT amendment A (a per-address counter of "this cookie owns no entry" answers, 60 a minute) is NOT taken (BOSS, 20 Dec):** once
   reached it would answer 429 to every phone at that address, so one phone sending a junk cookie a second would stop every waiting
   guest's status poll on the store Wi-Fi. That breaks the rule kept at the top of this spec. The 1200 cap alone stands.
4. **S-12: accepted as LOW, no change to seats.** The server cannot tell two phones from one phone that forgets its cookie, and any
   address cap would lock out real tablemates on store Wi-Fi. It needs the table's code, is bounded by billed heads, the refusal already
   says "This table is full. Ask your server.", and staff have the remedy: re-issue the Table code on the till, or Clear on the ERP Table
   codes page (`endCodeAndSignOut`, `packages/domain/src/diner/issue.ts:114`), which signs every phone out. Feedback stays one per seat.
   Build nothing; the register row records the acceptance, the remedy, and this consequence in plain words: one person holding the table's
   code can leave up to billed-heads feedback entries, so "one feedback per device per visit" (Ian, 15 Dec) is one per SEAT in practice.
   BOSS tells Ian; it matters if feedback ever feeds staff scores or pay.
5. **S-13: per-phone limits on the table routes.** The fixed-window limiter already used by `handleMenuHash`
   (`server/diner/menu-handlers.ts:78-87`), keyed the same way (keyed hash of the verified participant), same 429 and `DINER_TOO_MANY`:
   bill request + cancel together 6 a minute; bill read 30; service send (call staff, griller) 10; service list 30. Constants beside
   `MENU_HASH_LIMIT`. Seats are bounded by billed heads, so per-phone limits bound the table.

## Not in scope (report, do not build)
- `handleStore`'s read limit (60 a minute per address) was checked on 20 Dec and is fine: the page reads it once on landing and on
  check-in (`lobby/page.tsx:22`, `check-in/page.tsx:40`); the 10 s poll calls `/me`, not `/store`.
- Order routes: report whether they have any per-phone limit.
- Moving limiters to the database; signing device cookies; any new ERP setting.

## Tests (each rule: the refusal test, and a fail-before by mutation)
- S-06 (`diner-join-routes.test.ts`): 40 wrong typed codes from one address, then (i) a typed join from that address is refused with the
  pause sentence, (ii) a QR join with a good token from that address SUCCEEDS, (iii) a forged QR link is refused, (iv) 30 wrong tries on
  ONE code from several addresses, then a good QR link for that same table still joins.
- S-07 (`lobby-routes.test.ts`, `t741-s2-lobby-limits.test.ts`): the 31st check-in attempt in a minute from one address is refused and the
  domain `checkIn` is not called (spy); two IPv6 addresses in one /64 share the hour count; two in different /64s do not.
- S-08 (`lobby-rate-limit.test.ts`, `lobby-routes.test.ts`): 1201 `/me` calls in a minute from one address, each with a new cookie value:
  the last is refused; a phone at another address is not; 60 phones each polling `/me` 6 times in that minute from ONE address are never refused.
- S-13 (`diner-bill-request-routes.test.ts` and beside it): the 7th request/cancel in a minute from one phone is refused, nothing is
  written (no service row, no audit row); another phone at the same table is not refused; same shape for the three other limits.
- The ERP hint: the existing LobbySection test (or one line added) pins the sentence.

## Gates
`npx tsc --noEmit -p apps/customer` and `-p apps/erp`; `apps/customer` unit tests in full; the touched integration files plus
`t721-diner-join`, `t455-s2-lobby`, `t741-s2-lobby-limits`, `t733-diner-service`. Mind `apps/customer/vitest.config.mts` aliases if a new
`@shareat/core` export is added.

## Done outputs
Branch `fix/t757-customer-limits`, one commit, register rows DEF-1044 (S-06), DEF-1046 (S-08), DEF-1051 (S-13) `fixed`; DEF-1045 (S-07) `partly fixed` (the brake and the IPv6 count are built; the
5-an-hour-per-address lockout closes only when each store's value is raised on the ERP screen, which is Ian's);
DEF-1050 (S-12) `accepted` with the remedy; neutral wording (what was tightened, not how to misuse it). Fail-before lines, the
"report" answer, what was not run.

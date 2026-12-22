# T-774 — The clock tablet opens with no internet

> **Status:** BUILT 23 Dec 2026 (branch feat/t774-clock-offline). Spec by BOSS, 23 Dec. No migration. Sonnet builder; Sonnet audit (attendance is pay evidence).
> Source: launch gap check at `ea9fb9fa0`, item P7. Ian, 23 Dec: "proceed to next sensible jobs towards launch of 3 apps".

## The problem
The clock can record punches offline (Firestore queues them), but only if the page is already open. If a tablet restarts or reloads during an outage, two things stop it:
1. **The page does not open.** `public/sw.js` covers `/pos` only; nothing is registered for `/clock`.
2. **Even with the page saved, it would ask to be paired again.** `apps/erp/src/app/clock/page.tsx` calls `u.getIdTokenResult()` inside `onAuthStateChanged`. The token lives one hour. Offline and older than that, the SDK tries to refresh and throws `auth/network-request-failed`; nothing catches it, `claims` stays null, and the terminal shows its pairing screen. Prove this first with a failing test.

## What to build
### S1 — The page opens offline
- A **separate** worker `apps/erp/public/clock-sw.js`, scope `/clock`, cache prefix `shareat-clock-`. Do not widen `sw.js`: its shell is one signed-in person's page and has its own purge rules, and a tablet can run both apps.
- Rules, copied from `sw.js` where they fit:
  - `/api/*`: network only. Other origins (Firebase): untouched.
  - `/_next/static/*`: cache-first.
  - `/models/human/*`: cache-first, saved after install so camera mode can start offline. These files are not content-hashed, so they live in the build-versioned cache. About 9 MB: fetch them one at a time after activation, never block the page, and a failure is retried at the next online start.
  - Navigation to `/clock`: network-first with the 5 s timeout, saved as the shell only when it is the plain `/clock` 200 page; offline falls back to it. A 5xx changes nothing. A redirect or 4xx deletes it.
- Update rule: a new worker waits, and takes over only when no punch is waiting on this device (Firestore pending count 0 AND the face queue empty) and the tablet is online and idle; then reload once. Reuse the shape of `mayActivateUpdate` / `activatePosUpdate`.
- Register from a client component in the clock layout, production only, every failure swallowed. Share helpers with `offline-sw.ts` only if it does not add POS code to the clock bundle. `clock-route-is-client-only.test.ts` must stay green unchanged.
- The saved page's `photoBucket` and `posOn` are those of the last online visit. That is fine: they are per tablet, not per person.

### S2 — The terminal knows itself offline
- On every successful `getIdTokenResult`, save `{ uid, deviceId, storeId }` in localStorage (try/catch; storage may be blocked).
- When it throws a **network** error only, and the saved record's `uid` equals the current user's `uid`, use the saved ids. Any other error, or no matching record: a plain sentence on screen, never an unhandled rejection. Retry on the `online` event and replace the ids with the real claims.
- Clear the record on every sign-out path (`no_clock`, the SDK dropping the user).
- This grants nothing. The saved ids only choose which mirrors to show and what a queued punch says about itself; Firestore and Storage rules still judge the real token when the punch is sent. Say so in the comment.
- The offline first-ever start (never signed in) keeps today's sentence: a terminal must sign in once while online.

### S3 — Camera mode
- Check that `FaceClock` and `lib/terminal/face/online.ts` reach their existing offline path from a cold start (the keypad's ID + PIN check is a server call; `lane.ts` / `queue.ts` say what happens offline). Do not invent a new offline PIN rule. If camera mode cannot take a punch offline today, keep the behaviour, make the screen say it plainly, and report it to BOSS.

## Tests (red first)
- Worker, driven whole through a fake worker scope the way the POS worker's tests are: each route class; the shell saved only for a plain 200; a redirect deletes it; 5xx keeps it; offline serves it; a new version deletes only `shareat-clock-*` caches and never `shareat-pos-*`, and the reverse for `sw.js`.
- Page: token refresh fails offline with a matching record -> the clock screen, not pairing; a different uid -> not used; a non-network error -> not used; back online -> real claims win; sign-out clears it.
- Update gate: a waiting punch or a waiting face photo blocks activation.
- One browser proof on BIBO with a production build into a separate dist dir if the machine allows it: open `/clock` online, stop the server, reload, the page opens. If it cannot be run, say so; do not claim it.

## Out of scope
POS worker changes, the clock's look, new offline rules for PINs.

## Audit 23 Dec
**Ruling (BOSS), finding 1:** the tablet never guesses in or out when it has no fresh answer. It asks "Clock in" or "Clock out", and the punch and the result screen use that choice. The server still decides what the punch means. No choice in 30 seconds records nothing and says so.

| Finding | Done |
|---|---|
| 1. A clock-out with no server answer was sent as IN | Camera: asked whenever `begin` gave no answer. Badge: asked when offline or the day feed is from the cache (the listener now reports `fromCache`). Online and fresh: unchanged. The badge cooldown is unchanged |
| 2. A slicer offline was paid as regular | After "Clock in" the typed Employee ID is matched to the roster `staffCode` (`SE-007` is 7). A slicer is asked; an unknown ID is asked if the store has any slicer |
| 3. One person could file two punches | `finish` leaves the tappable stage first; one `clientPunchId` per passcode entry, sent once |
| 4. The saved page could name unsaved files | The shell is replaced only after every file it names is saved, inside `waitUntil`; the page is not delayed |
| NITs | 4 s limit on the sign-in check; a failed retry keeps the clock screen; FaceClock holds the update gate; the offline path only on a network failure or the wait |
| 5. Weak tests | Queued item asserted with a real roster; "no clock" clear tested alone; wiring of hook, worker and scope tested |

**Left as is:** `pos/_shell/offline-sw.ts` still uses `serviceWorker.ready`. `getRegistration('/pos')` does not wait for the first activation, so the first precache message and the update watch would be lost. Camera mode has no per-person cooldown on the tablet (there was none before).

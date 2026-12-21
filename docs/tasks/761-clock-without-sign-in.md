# T-761 — clock in or out without a staff sign-in; Employee ID + PIN at every PIN door

**Status (21 Dec 2026):** S1, S2, b and c shipped, PR #613. Later slices (remove the passcode-only lookups at the other PIN doors) are open. **Earlier:** spec, AUDIT-approved 20 Dec with conditions (folded in: 1.3, 1.5, 1.6b, 4.3, 4.4). **Bible:** row 593 (Ian, 19 Dec 2026, relayed through AUDIT; his own confirmation is owed
before slice 4 is built). **Branches:** one per slice, `feat/t761-s1-clock-id-pin` first. **Register:** closes the LOW
remainder of DEF-1042 (S-04) in slice 5.

## What v1 and v2 do today (facts, origin/main 2261c20a3)
- A staff PIN is 6 digits, stored as a slow hash (`packages/auth/src/credentials.ts:55-56,112-116`). Beside it sits a second
  value, `lookup_hash`, that lets the server FIND a person from the PIN alone. It is unique among live PINs
  (`packages/db/schema/sessions.ts:131-133`), which is why setting a PIN can answer "That PIN is already in use"
  (`packages/auth/src/sessions.ts:995-999`): a sentence that tells the asker somebody holds that PIN.
- Five doors find the person from the PIN alone: the clock tablet's passcode (`packages/auth/src/clock-passcode.ts:48-76`,
  used by face begin, face punch, manager override and tablet enrolment), the "terminal" step of the sign-in page
  (`apps/erp/src/app/sign-in/actions.ts:77-86`), the administrator approval behind danger buttons
  (`packages/auth/src/admin-approval.ts:49`), the manager approval at the till (`packages/auth/src/pos-approval.ts:54`) and the
  signature PIN (`packages/auth/src/signer-pin.ts:52`, which already knows who must sign).
- The till tablet's own sign-in already uses Employee ID + PIN (`signInWithStaffCodeAndPin`, `sessions.ts:636`; the ID is the
  staff number, unique per store, `findLiveEmploymentByStaffNumber`, `packages/db/src/repo/employment.ts:239-252`).
- The clock tablet never checks a passcode itself. Online it sends it over TLS; offline it SEALS it to the server's public
  key and queues the ciphertext; the server opens and checks it at ingest (`packages/domain/src/attendance/face-clock.ts:6-7,
  22-23`; the inbox rule already carries the sealed blob, `firebase/firestore.rules:59-86`). A wrong passcode records nothing.
- A punch with no usable face is already a known outcome: verdict `no_face`, shown to the manager under "Camera clock-ins to
  check" (`packages/db/schema/attendance-face.ts:26`; `apps/erp/src/app/attendance/FaceReviewSection.tsx:16-19`). Today the
  tablet does not let a person finish without the camera unless a manager overrides (`FaceClock.tsx:369-384,421`).
- A paired till tablet has no link to a clock terminal and holds no sealing key.

## The goal
A person can always record their time on a registered device, with or without a working scanner or connection, and nobody
has to be signed in for it. A PIN alone never identifies anybody: the Employee ID says who, the PIN proves it. No PIN, hash or
verifier is ever stored on or sent to a tablet (bible row 430 and T-185 stay true).

## Design decision (BOSS; AUDIT to confirm)
AUDIT's first sketch was a slow salted verifier mirrored to terminals. This spec does NOT do that: a 6-digit PIN behind any
hash is recoverable from a copied device in hours, for the whole roster. The clock already has the safer carrier: seal the
ID + PIN to the server key and let the server check it at ingest. Cost: an offline tablet cannot tell the person their PIN was
wrong; ruling 1.6 covers that.

## Slice 1 — the clock takes Employee ID + PIN, and works without the camera
1.1 **Identity.** `verifyClockPasscode` gains `employeeId` (1 to 3 digits). It resolves the live employment AT THIS STORE by
    staff number, then that person's live PIN, then `verifyPin`. It no longer reads `lookup_hash`. Unknown ID, no PIN, wrong PIN,
    not allowed to sign in, a terminal identity: ONE sentence ("That Employee ID and PIN do not match."), and the slow hash
    is always computed (the existing dummy-hash pattern) so timing does not say which.
1.2 **Every clock door uses it:** face begin, face punch (online and sealed), manager override (the manager's own ID + PIN),
    tablet enrolment (`face-tablet-enrol.ts:37`). The keypad asks for the ID first, then the PIN.
1.3 **Throttle.** Two buckets, both existing kinds, both charged on a miss: the tablet's (`{store, staffCode:'CLOCK-<terminalId>'}`,
    unchanged limits) and a NEW key for the claimed ID, `{store, staffCode:'CLOCKID-<n>'}`: 5 misses in 5 minutes pause it for
    5 minutes (row 568). It is a different key from the till's sign-in bucket for the same person, so someone locking an ID
    at the clock cannot lock that person out of the till, and the reverse. The store-wide bucket is no longer charged by the
    clock (a PIN alone finds nobody any more). The pause sentence says what still works: "Too many wrong tries for that
    Employee ID. Use your face or badge, or ask a manager." (AUDIT accepts that a coworker can pause someone's backup this
    way: face, fingerprint and badge are not affected.)
1.4 **The backup (row 593 point 4).** On every "no camera" stage (`not_enrolled`, `camera`, `engine`) and on a new plain
    button under the camera, "Use ID and PIN", the person may finish without a face. The punch is recorded with verdict
    `no_face` and so lands on the manager's existing check list. The label there becomes "ID and PIN only". No manager needs
    to be present. Manager override stays for its own purpose (born approved).
1.5 **Offline.** Unchanged carrier: the document's clear fields do not change, so there is NO rules deploy and NO new punch
    method. Offline punches are always flagged, as today. **Replay (AUDIT condition):** the sealed plaintext holds the event's
    own id, the claimed Employee ID, the in/out intent and the device time, besides the PIN. At ingest the server checks each
    against the outer event and refuses a mismatch, and refuses a blob whose hash it has already accepted or quarantined
    (builder: report FIRST what the seal binds today, `@shareat/core/face-seal` says clientPunchId + deviceId + occurredAt, and
    add only what is missing). Test with fail-before: an old sealed blob re-posted under a new event id is refused.
    Register note: the device time of an offline punch is the tablet's own, as for face punches; these punches are flagged
    for the manager anyway.
1.6 **A wrong PIN typed offline (ruling).** The tablet cannot know, and pay comes from the clock, so the attempt must not
    vanish. At ingest the event is quarantined as today (no passcode, no embedding, no blob kept) but the redacted copy KEEPS
    the claimed Employee ID, the time and the in/out intent, and the lane's quarantine list shows it as "ID 12 tried to clock
    in at 08:02; the PIN did not match". The manager adds the punch by hand if it was genuine. Nothing is recorded by itself.
    It charges the `CLOCKID` bucket like an online miss; a paused bucket defers the event, as M6 does today.
1.6b **A daily ceiling per person across BOTH doors (AUDIT condition).** The 5-in-5-minutes buckets alone would let a
    stolen tablet drain an endless queue of guesses at the bucket rate, and the clock and the till would each give their own
    guesses at the same PIN. So: one more counter per claimed Employee ID at the store, `{store, staffCode:'PINDAY-<n>'}`,
    charged by every miss at the clock's ID + PIN door AND at the till's ID + PIN sign-in. Past 20 misses in a rolling
    24 hours (a code constant, a security value like row 568): the clock stops CHECKING for that ID: further ID + PIN events
    are quarantined unevaluated (no hash is run, so a right PIN does not get through either), and ONE item is raised for the
    manager ("Many wrong PINs for ID 12 today"). The till refuses that ID with its existing stopped sentence. A manager
    clears it on the person's staff page (builder: report FIRST whether the existing reset there, `resetActorCap` /
    `reopen` in `packages/db/src/repo/pin-attempts.ts`, can clear this key, and wire it; say what the till's own daily
    limits are today). Accepted trade-off, as today's limits already have it: a coworker can use up someone's ceiling; the
    manager clears it. Tests with fail-before by mutation: the 21st miss of the day is NOT verified (assert no hash ran); a
    right PIN after the ceiling still goes to quarantine; misses at the till count toward the clock's ceiling and the reverse;
    the manager's clear re-opens both.
1.7 **Old queued punches.** A sealed event with no Employee ID (queued before the upgrade) is still resolved by the PIN
    alone until slice 4 ships. Slice 4 therefore ships no sooner than 30 days after slice 1 is live (the inbox keeps a face
    event 30 days at most).
1.8 Tests, each with a fail-before: right ID + right PIN records; right PIN with ANOTHER person's ID refuses (mutation: fall
    back to the PIN lookup); an ID at another store refuses; unknown ID costs the same hash work (assert the dummy verify ran);
    5 misses pause the `CLOCKID` key and leave the till sign-in bucket untouched; a no-face punch is recorded `no_face` and
    listed; a sealed offline event with a wrong PIN leaves a quarantine row that holds the ID and no secret (scan the row for
    the PIN and for a marker in the blob); a legacy sealed event without an ID still ingests.

## Slice 2 — easy PINs are refused (row 593 point 3)
`setPin` (`sessions.ts:974`, the only writer) refuses a PIN that is one digit six times, or six digits each one more or one
less than the one before (123456, 654321, 012345, 987654; no wrap-around). A format rule beside the length rule in
`packages/core/src/pin-rules.ts`, a code constant like row 568. Sentence: "Choose a PIN that is harder to guess." PINs already
set are not touched (the server cannot read them). One unit test over the rule, one through each caller's action.

## Slice 3 — "Clock in/out" on the till tablet's sign-in screen (row 593 point 1)
3.1 `TabletSignInForm.tsx` gains a "Clock in/out" button. It opens Employee ID, PIN and In / Out. Nobody is signed in and no
    session is created.
3.2 The server action proves the device with the pairing cookie (`resolvePosTablet`, re-checked on submit), takes the store
    from the pairing, and runs the SAME identity check and the same `CLOCKID` bucket as slice 1, plus a per-tablet bucket
    keyed on the pairing id. An unpaired browser gets nothing (the button is not rendered, and the action refuses).
3.3 The punch is recorded as an ID-and-PIN punch flagged for the manager, like 1.4. ⚠ The builder reports FIRST what
    `attendance_punches` needs for a punch whose device is a till pairing, not a clock terminal (the `source` and device
    columns and their CHECKs). If a new allowed value is needed, that is a hand-authored migration and the full suite is the
    gate; if the existing columns can carry it honestly, no migration.
3.4 **Online only in this slice.** Whether the till tablet must also clock people while offline is a question for Ian (it
    needs a sealing key on the till and a new outbox event; the scanner clock already covers offline).

## Slice 4 — the remaining PIN-only doors, then PINs may repeat (row 593 points 2 and 3)
Blocked on two things: Ian's own word on the question below, and 30 days after slice 1 (ruling 1.7).
4.1 Signature PIN: verify against the expected signer's PIN directly (it already asks for the ID).
4.2 The sign-in page's "terminal" step and both approval doors ask for Employee ID + PIN; the one-sentence refusals and the
    "authority computed in full" rule of T-412 and T-424 stay exactly as they are.
4.3 **People with a PIN and no Employee ID** (the owner and administrators who are not on a store's staff list). They must be
    able to approve. Recommended: every PIN holder without a staff record gets a short ID of the same kind, shown on their
    user page, issued when their PIN is. The builder first reports how many such people exist in the seed and how the ID
    would be stored; that design comes back for a ruling before code. AUDIT conditions: the ID is never derived from the PIN;
    and an ID must be unique in the scope each door resolves it in (staff numbers are unique per store today and store doors
    resolve per store; an organisation-level approval needs an organisation-unique ID, with a unique index to pin it).
4.4 Only then: a hand-authored migration drops the unique index on `lookup_hash`, `setPin` stops checking and stops writing
    it, and both "already in use" sentences are deleted. Full suite on a fresh database. **From this cutover (AUDIT
    condition) a sealed event with no Employee ID, whatever its age, is quarantined for a manager and never resolved by PIN
    alone**; the 30 days of 1.7 is a courtesy window, not the safety. A guard test greps that nothing in `packages/` or
    `apps/` resolves a person from a PIN without an ID.

## Slice 5 — the till's offline cashier switch carries proof (closes S-04's remainder)
After T-755 S2 is merged. At an offline switch the till seals the typed ID + PIN to the server key (the public key is fetched
while online through a pairing-cookie route and cached, as the clock does) and sends the blob with the first event after the
switch. The server opens it, checks the PIN for that person, and records proven or not proven beside T-755's
`offline_actor`; not proven goes on the manager's attention list (T-762). The device-only PBKDF2 verifier stays as the
on-device gate. If Ian rules that the till clocks offline (3.4), the same key route serves it.

## For Ian (plain words)
1. Confirm in your own words: "a PIN alone never identifies anyone" also covers a manager approving a refund at the till and
   an administrator approving a danger button. They would type their Employee ID, then their PIN.
2. You and any administrator who is not on a store's staff list have no Employee ID today. Recommended: you each get a short
   ID number, shown on your user page.
3. Should the "Clock in/out" button on the till also work with no internet? The scanner clock already does. Recommended: not
   in the first version.
4. When someone types a wrong PIN at an offline clock, nothing is recorded; the manager sees "ID 12 tried at 08:02, PIN did
   not match" and adds the punch by hand if it was real. Say if you would rather record it and flag it.

## Not in this task
Changing PIN length or lockout numbers (row 568); a settings screen for any of these (security constants); showing a
person's Employee ID to coworkers anywhere new; removing the `lookup_hash` column itself (a later clean-up).

## Gates
Slices 1, 2, 3 (no migration unless 3.3 says so): `npx tsc --noEmit -p apps/erp` exit 0; the new tests; `t659-*`, `t464-*`,
`t416-*`, `t412-*`, `t424-*`, the attendance ingest and lane tests, the firebase rules tests if the emulator is available
(the rules do not change; say so if not run). Slice 4: the full suite on a fresh database on its own PR. Every slice goes to
AUDIT before merge (auth code).

## Rulings after the S1+S2 review (AUDIT, 20 Dec 2026)
- **The PIN-only door goes now, not in slice 4.** No clock tablet is paired and nobody uses v2, so no older sealed event exists; rule 1.7's 30-day wait is dropped. Every sealed blob must carry the Employee ID and the bound punch id, intent and time. Slice 4 keeps only what is left of it (the consent PIN door).
- **The till names the stopped ID.** A daily-ceiling stop at the till gets its own sentence and raises the same manager item the clock raises.
- The blob-hash ledger of 1.5 stays deferred: with the PIN-only door gone, punch-id dedup plus the binding covers re-file, flip and move.
- Built as "T-761 b" on the same branch.

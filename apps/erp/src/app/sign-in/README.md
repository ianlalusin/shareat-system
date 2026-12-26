# sign-in

## Overview

Handlers and helpers at `/sign-in`. Email/Firebase, provisioned terminal and paired-tablet sign-in and session lifecycle.

Parent blueprint: [up one directory](../README.md).

## Interface

- [lib.ts](./lib.ts) — `NOT_LINKED_MESSAGE`, `safeNext`, `VerifiedSignInOutcome`, `resolveVerifiedSignIn`.
- [EmailSignInForm.tsx](./EmailSignInForm.tsx) — `EmailSignInForm`.
- [OldStoreSignIn.tsx](./OldStoreSignIn.tsx) — `OldStoreSignIn` (T-667 S2: the old store sign-in as one small link; S9 removes it).
- [tablet-copy.ts](./tablet-copy.ts) — `TABLET_SETUP_HREF`, `deadTabletSentence`.
- [tablet-jobs.ts](./tablet-jobs.ts) — `tabletJobs`: what a linked tablet is for. A phone with only Stockroom on goes to `/stockroom`.
- [TabletSignInForm.tsx](./TabletSignInForm.tsx) — `TabletSignInForm`.
- [TabletLinkPanel.tsx](./TabletLinkPanel.tsx), [CodeScanner.tsx](./CodeScanner.tsx), [tablet-link-actions.ts](./tablet-link-actions.ts) — T-766 S1: an unset-up tablet presses **Scan code**, reads the QR a manager shows on the Tablets page (BarcodeDetector, else bundled `jsqr`), then shows "Waiting for approval" and the 4-digit match code and asks the server every 3 seconds. `claimTabletLinkAction` is limited to 10 a minute per address (`x-real-ip`; no header = one shared bucket); `pollTabletLinkAction` is cookie-authenticated, read-only and not counted. A linked tablet whose POS switch is off shows one sentence instead of Employee ID + PIN.
- [TerminalSignInForm.tsx](./TerminalSignInForm.tsx) — `firebaseSignInMessage`, `TerminalSignInForm`.
- [actions.ts](./actions.ts) — `verifyTerminalAction`, `signInWithTerminalPinAction`, `signInWithTabletPinAction`, `signInWithEmailAction`, `signOutAction`.
- [firebase-client.ts](./firebase-client.ts) — `signInFirebase`.

## Invariants

- Server-action exports are request adapters; domain/auth functions retain their own business and capability checks.
- Files declaring `use client` execute browser state/effects; props and callbacks form their component boundary.

## Side Effects

- Submitted forms invoke `signInWithTabletPinAction`; these adapters perform the authorized workflow and return feedback/navigation.
- Invokes `signInWithFirebase`, `signInWithEmailAndPassword`, `signInWithEmailAction`, `signInFirebase`, `signInWithTabletPinAction`, `signInWithTerminalPinAction`, `signInWithPin`, `signOut`, `signInOnPairedTablet`, `setSessionCookie`, `setSetupIdentityCookie`, `setPosTabletCookie`; persistence or external operations belong to those called services.
- Repository calls: `organizationsRepo.anyOrganizationExists`. These execute through the surrounding transaction context.
- Action/navigation helpers redirect responses and, where used, carry safe flash feedback or retained form values.
- Browser effects synchronize component state with DOM, timers or external subscriptions; cleanup is owned by the relevant effect.

## Verification

Commands available from the repository root: `npm run typecheck`; `npm run test` (ERP/shared unit project); `npm run test:integration` (database suite, real PostgreSQL). Select affected tests when changing implementation, and coordinate shared test-database access. These commands were not run for this documentation-only change.

Coverage: 7 local production/configuration files scanned; 50,000 bytes, at most 300 lines per implementation file. This contract lists the inspected boundary; large files may contain additional declarations beyond that window.

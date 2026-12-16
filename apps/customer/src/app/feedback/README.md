# apps/customer/src/app/feedback

## Overview

Feedback form at /feedback (T-731): stars, an optional note (up to 1000 letters) and an optional name (up to 80). One feedback per phone per table visit.

## Interface

- Default Page wraps FeedbackScreen in RequireSession. On open it asks `CustomerData.getFeedbackState` (so a reload shows the thank-you, not the form); sending calls `CustomerData.submitFeedback`, which returns a `FeedbackOutcome` (`managerAlerted`, `googleReviewUrl`).
- Real layer: `GET` and `POST /api/diner/feedback` (`src/server/diner/handlers.ts`). The table and the phone come from the signed cookie, never from the form.

## Invariants

- A rating must be chosen; the text controls cap input at the database's limits and the submitted text is trimmed.
- The Google review button shows only when the server returned a link (the store has one AND the stars reach the business rule `customer.google_review_min_stars`) and the link is https.
- The manager alert is decided by the server (`customer.feedback_alert_max_stars`); this screen only tells the diner a manager has been told.
- Motion comes from the shared kit (`src/lib/motion.ts`): sheet slide-up, star pop, success check, Google link fade-in. All of it is off under `prefers-reduced-motion`.

## Side Effects

- Submits one feedback row for the phone's table visit; offers an external review link when the server returns one.

## Verification

- From the repository root: `npm test -w @shareat/customer`. This app has its own Vitest configuration; the root unit project excludes it. The rules run on PostgreSQL in `packages/domain/tests/integration/t731-diner-feedback.test.ts`.

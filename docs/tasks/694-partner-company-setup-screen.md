> **Status:** RULED 10 Dec 2026, not started.

# T-694 — Setup screen for franchise and licensee companies (replaces the command for Ian)
Ian, 10 Dec 2026: "yes make a setup screen for franchises and licensees" (after hearing Padre Garcia onboarding is a command: scripts/onboard-franchise.ts, docs/ops/README.md "Onboarding a franchise").
Scope: an ERP screen (super-admin only, Ian's company) to set up a partner company in one guided form: kind (Franchise | Licensee), company name/code/registered identity, first store (name, code, address), owner (name, email; manager role, no employment), staff list (name, email/phone, position), and per kind: Franchise = commissary link + price-list snapshot (onboard-franchise steps 8-10); Licensee = % tech fee + billing settings (T-693). Shows a dry-run plan first ("this will create …"), then Confirm; re-run safe ("already set up"); every step audited. Data never leaves the screen into files/chat.
Reuse, don't duplicate: call the same domain function the script uses (move its body into a domain function both call); the script stays for rehearsals.
Out: editing partners after setup (existing screens), master-data load and clock terminal (separate steps, but the screen links to them as next steps).
Depends on: T-693 (licence agreement + fee) for the Licensee branch.
Status: recorded (BOSS spec + scheduling).

## Ian + research, 10 Dec — RULED
- Padre Garcia is NOT yet set up on production (Ian, 10 Dec) — it will be the first company created with this screen; the screen must still recognise an existing company by code and never create twice.
- Research (specs/research/694-partner-setup-screen.md): onboardFranchiseOrganization is already a domain function (organizations/onboard-franchise.ts:115); only arg parsing/plan print is script-only; steps 2–7 are not idempotent alone. Required: a RESUME path for a half-set-up company (detect which steps exist, offer to finish the rest), and re-run = "existing, nothing to do" when complete.
- Screen: super admin only; pick Franchise or Licensee; fill the onboarding file fields (company, code, store, owner/manager, staff); Dry run shows the exact plan; Confirm runs it; every step audited; result page lists what was created.
- Build T-694 together with T-693 in one job (the Licensee branch needs T-693's agreement table).

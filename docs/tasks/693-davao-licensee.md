> **Status:** RULED 10 Dec 2026, not started.

# T-693 — ShareAt Davao as a LICENSEE company (separate entity, pays a % tech fee)
Ian, 10 Dec 2026: "how do i add a store that is not a branch say shareat davao its not a branch nor a franchise it was a partnership but we sell our ownership it pays us for using the tech but its not in our control anymore may be treated as separate entity with same business design". Answers: no commissary; fee is a PERCENTAGE of their sales; Ian's company may VIEW Davao's sales read-only.

Ruling (BOSS): Davao = its own organization (own books, staff, stock, menu, admin), walled off by org isolation. Ian's company sees Davao's SALES only, read-only. On Ian's books Davao is a CUSTOMER billed a monthly tech fee = rate × Davao's net sales for the month.
Reuse: organizations/onboard-franchise.ts (T-398 S7b Padre Garcia) steps 1-6 (org, Ian as first admin, store + room, owner as manager w/o employment, staff); skip the commissary steps 8-10.
New:
1. Agreement kind: a licence agreement (like franchise_agreements, or the same table with kind 'licence') holding the % rate (business setting with UI door: who may set it, audited, effective-from), billing day, the Davao customer on Ian's side. No royalty logic.
2. Read-only sales view: reuse view_franchise_sales (or a sibling capability) so Ian's admins see Davao's daily sales on the franchise/licensee report — nothing else (no staff, costs, stock).
3. Monthly fee: a draft invoice on Ian's AR each month = rate × Davao's verified net sales (state which sales figure: net of discounts/VAT — confirm with Ian at spec time), posted only when an admin approves; posting pattern looked up in docs/POSTING-PATTERNS.md (customer AR / other income), never invented.
4. Onboarding run: script (as franchise), builder runs it; dry-run first.
Open at spec time: which sales base the % uses (gross vs net of VAT/discounts); start month; Davao's go-live (row 523: POS v2 + ERP v2 together).
Status: recorded, not specced. Migration likely (agreement kind + rate).

## Ian's answers, 10 Dec (via BOSS) + research (specs/research/693-davao-licensee.md) — RULED
- Fee base: GROSS monthly sales — "gross monthly i must be able to set it like 3% of gross create a screen for this". So: a Licensee settings screen (super admin / admin with a new capability e.g. manage_licensee_agreements) where Ian sets the rate (%, 2 decimals, effective-from date; history kept; audited before/after), the billing day, and the Davao customer it bills on Ian's AR. Gross = the licensee org's sales before discounts/refunds as the sales reader (franchise_sales_daily, migration 0220) exposes; confirm the column; only verified days count.
- VAT: NONE on the fee ("No VAT").
- Access: SALES VIEW ONLY. No person of Ian's company inside Davao's org, no break-glass.
- Agreement storage: a NEW small table licence_agreements (org pair, rate history or a child rate table, billing day, customer id, active) — not a kind on franchise_agreements (research: that table is tied to franchisor break-glass, hand-guarded in 0220, no rate column).
- Monthly fee: a DRAFT customer invoice on Ian's AR for rate × gross of the month, created on the billing day (scheduler job, recorded in scheduler_runs) or by a "Prepare this month's fee" button; posted only when an admin approves (existing AR draft→posted flow, ar.ts:32). Posting pattern: look up in docs/POSTING-PATTERNS.md — the closest is the period-fee pattern (channel_charge ~1406) adapted to customer AR / other income; if no pattern fits, the builder STOPS and reports (BOSS adds the pattern), never invents.
- Onboarding: reuse onboardFranchiseOrganization steps 1–7 minus commissary (8–10) through T-694's screen.
- Migration: 0316 (0313 T-688, 0314+0315 T-659 S4 — 0315 taken by the S4 audit fix pass 10 Dec). Bible row next free at build time (expect 529).

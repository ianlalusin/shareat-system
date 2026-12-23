# WO-17 | T-780 | Staff infractions | AGREE FIRST (database, private staff data) | after launch work
Goal: a manager records what happened, when and to whom, and sees one person's record. v1 has 89 in all at Lipa, 7 since November.
Branch: `antigravity-17-infractions`. Migration number: the one in NEXT.md.
Read: the salary-advance module (packages/domain/src/salary-advance, apps/erp/src/app/salary-advances) as the model; ADR-012 section 5; CAPABILITY-MATRIX.md; bible line 1056 (who may read staff-private data).
Tables: `infraction_types` (org, name, points 1 to 10, active) and `staff_infractions` (store, person, type, name and points COPIED, incident date, note, recorded by/at, voided by/at/reason).
Rights: `record_infraction` (manager at the store, admin), `manage_infraction_types` (admin). Nobody records one about themselves. A person does not see their own record here.
Screens: a section on `/staff/[employmentId]`, a list `/staff/infractions` (store and month), types under Settings.
Rules: never edited, only voided with a reason. No effect on pay, leave or access. Date not in the future.
Left out on purpose: automatic ones (late, absent, failed checklist), severity words, memos, v1 history.
Tests first: each refusal (no right, other store, self, future date, void twice); the name never appears in the activity log; registries.

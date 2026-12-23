# WO-15 | T-779 | Checklists: data and rules | AGREE FIRST (database, permissions)
Why: Lipa staff file about 10 checklists a day in v1 (298 in 30 days). v2 has no place for them, and Lipa moves on 1 February.
Goal: each shift's duties are ticked once a day by a named person, with a photo where one is asked for, and a manager accepts it or sends it back.
Branch: `antigravity-15-checklists-data`. Migration number: the one in NEXT.md.
Read: C:\shareat\antigravity\DB-RULES.md; docs/decisions/ADR-012 section 5; the wastage module as the model (packages/domain/src/wastage, packages/db/src/repo/order-wastage.ts, its schema); migration 0356 (how a new right reaches positions); packages/domain/src/files/index.ts (purposes); docs/decisions/CAPABILITY-MATRIX.md.
Tables: `checklist_templates` (org, store, shift opening|mid|closing, position null = anyone, name, active, order), `checklist_template_items` (text up to 200, needs_photo, order, active), `checklist_reports` (store, template, business_date, status submitted|sent_back|accepted, submitted by/at, decided by/at, manager note), `checklist_report_items` (text and needs_photo COPIED at submit, done, file id null, sent_back). UNIQUE (template, business_date). An accepted report never changes.
Rights: `submit_checklist` (all store positions by default), `review_checklist` and `manage_checklists` (manager, admin). Photo purpose `checklist_photo`.
Functions in `packages/domain/src/checklists/`: save template; list what is due today and what is missing; submit; send back (note and at least one item); resubmit (only sent-back items change); accept (never one's own). All `authorize()` first, audited, idempotent on the report id.
Rules: items come from the template on the server, never from the page. A needed photo missing = refused. Only today, or yesterday until 06:00 (a business rule with a screen value, not a constant).
Left out on purpose: AI photo judging, photo time-stamp checks, ground checks, automatic infractions, v1 history.
Tests first (write them; BOSS runs the database ones): each refusal (no right, other store, own report, second report the same day, missing photo, too late, accepted report edited, unknown item); template edited after submit leaves the report alone; classification, RLS and trigger registries.
Not: no screens (WO-16), no v1 import.

# T-752 — company manuals as a private source for Ask ERP

**Status (21 Dec 2026):** shipped, PR #620 (migration 0355), including the b part. **Earlier:** spec, AUDIT-approved 20 Dec with three test conditions (folded in). **Branch:** `feat/t752-ask-erp-manuals`. **Owner approval (relayed by AI BRAIN 20 Dec, to confirm with Ian in
his own words before the build is merged):** three manuals become a source for Ask ERP: Store Manager Guide v2, Manager Training
Trainer Notes v2, Franchise Roles and Responsibilities v3. About 68,000 characters together; AI BRAIN's scan found no names,
phone numbers, e-mail addresses or pay amounts in them.

## Two facts that shape everything
1. **This repository is public.** The manuals are never committed, never pasted into a task, test, fixture, brief, PR or log.
   Tests use made-up text. The texts stay on the DELL until Ian pastes them into the ERP himself.
2. **Ask ERP "reads whatever the asking person can open, and nothing more"** (bible row 535). Today its knowledge is a file built
   into the app (`packages/domain/src/ask-erp/knowledge.generated.json`, four repo sources, test-pinned by
   `packages/domain/tests/unit/t641-knowledge.test.ts:60`) with two audiences: `everyone`, and `manager` = the asker holds
   `view_financial_reports` (`tools.ts:67,424`; `knowledge.ts:85`). There is no place for text that is not in the repo.

## The goal
The owner adds a document on a screen; Ask ERP answers from it only for people allowed to read that document; nothing about it
exists in git.

## Rulings
1. **One table, `ai_knowledge`** (the one ADR-014 §4.4 designed and T-641 deferred). Hand-authored migration (ADR-012 §5 checklist,
   next number after 0353), org-scoped with row security, classified in `packages/db/src/cutover/classification.ts` and
   `packages/db/src/rls/registry.ts`. Columns: `id`, `org_id`, `title` (1 to 120), `audience`, `body` (text, 1 to 100,000
   characters, CHECK), `status` (`draft` / `approved` / `retired`), `created_by`, `created_at`, `approved_by`, `approved_at`,
   `retired_by`, `retired_at`, `replaces_id` (nullable, same table). CHECKs: approved needs approver and time; retired needs both
   too; an approved row's `title`, `audience` and `body` never change (trigger, as ADR-014 says: a correction is a NEW row that
   retires the old one). The body lives in Postgres, not in file storage: it is small text and must be searchable in memory.
2. **Three audiences, stored per document, chosen on the screen:**
   - `everyone`: anyone who may use Ask ERP (`use_ask_erp`).
   - `manager`: also holds `view_financial_reports` (exactly today's `manager` audience; no new meaning).
   - `owner`: also holds `manage_ai_hub` (today the super admin only): the people who can open the document on the screen.
   For the three manuals: Store Manager Guide and Franchise Roles = `manager`; **Trainer Notes = `owner`**, because a manager in
   training holds the manager role, and the notes hold the answer keys. (For Ian: see the end.)
3. **The filter is in the data layer, not the prompt.** New repo function `listApprovedKnowledge(tx, orgId, audiences)` returns
   only `status = 'approved'` rows whose audience is in the list the CALLER computed from the asker's own capabilities
   (`everyone` always; `manager` when `ctx.manager`; `owner` when the asker holds `manage_ai_hub`, added to `HELD_CAPS` in
   `packages/domain/src/ask-erp/tools.ts:418-424`). `searchKnowledge` already takes extra chunks
   (`knowledge.ts:106-109`, third argument, unused today): the `searchKnowledge` tool (`tools.ts:176-187`) loads the allowed
   documents, cuts each into chunks (split on headings and blank lines, 1,200 characters at most, title = document title plus
   heading; a small pure function in `packages/domain/src/ask-erp/`, with a unit test) and passes them in. Draft and retired rows
   are never read. The audiences are computed on EVERY question from the capabilities the asker holds at that moment, never
   kept in the session, so a block or a role change takes effect on the next question. Chunks reach the model ONLY as a tool
   result, never in the system text. One extra statement per `searchKnowledge` call; no cache
   (`// shortcut: reads and chunks the approved documents on every search; cache per org when there are more than a few dozen`).
4. **The screen: Settings > AI hub > "Knowledge"** (`apps/erp/src/app/settings/ai-hub`), gated on `manage_ai_hub` like the rest of
   the hub. A table (not cards): title, audience, status, characters, approved by and when. One "Add" form: title, audience,
   body (a large text box; paste). Save makes a **draft**. A draft has one Edit (all-or-nothing save) and "Approve". An approved
   row has "Replace" (opens the form filled in; saving makes a new draft with `replaces_id`; approving it retires the old row in
   the same transaction) and "Retire" (`ConfirmDestructive`, reason required). Compact, button faces one or two words, no arrows.
   Field rules in `packages/domain/src/field-rules/`. The body is never put in a URL or a flash message. One line above the text
   box: "Do not paste personal data (names with pay, ID numbers, phone numbers)."
   Written down (AUDIT): `manager` documents follow `view_financial_reports`, so a bookkeeper granted that capability reads them
   and a manager blocked from it does not; a dedicated capability is the upgrade if Ian wants those to differ. The texts are in
   the database backups like every other row (see T-760 on where backups are kept).
5. **Domain actions** (`packages/domain/src/ai/knowledge.ts` beside the hub): `saveKnowledgeDraft`, `approveKnowledge`,
   `retireKnowledge`, `listKnowledge` (titles and facts, plus the body for one row when opened), each `authorize(manage_ai_hub)`
   first (the `t640-callai-callers` census and `domain-actions-have-callers` lists are updated). The person who wrote a draft MAY
   approve it (there is one owner). Audit, three new actions, security class: `ai_knowledge.saved`, `ai_knowledge.approved`,
   `ai_knowledge.retired`: id, title, audience, character count. **Never the body.**
6. **What goes to the AI provider.** Chunks reach the model only as a `searchKnowledge` tool result, after the privacy guard
   (`packages/ai/src/privacy.ts`), top five chunks, 12,000 characters at most, exactly as today's knowledge does. Questions and
   answers are still not stored (`ai_calls` keeps a hash only).
7. **Sources shown to the asker** name the document by its title (`AskSource`), as the built-in sources are named.
8. **The daily knowledge job is untouched** and can never carry these texts: it has no database access and its write list is the
   four repo files. Its skill file gets one line added by BOSS at wrap-up: "never copy text from `ai_knowledge` or from the
   Brain folders into the repository".
9. **Not in this task:** AI proposing notes (ADR-014's "AI proposes"), file upload (paste only), a reading library for staff,
   per-person grants, per-store documents, a new capability.

## For Ian
- Trainer Notes will be answerable only for you (the owner), because a manager in training is a manager in the system. If your
  trainers are other people, say who: the smallest change is a grantable "trainer" permission, a small follow-up.
- Text from these manuals is sent to the AI provider you chose in the AI hub when someone asks, the same as today's knowledge.
- After go-live you paste the three texts yourself (from the Shareat Brain folder on the DELL; AI BRAIN gives the exact path) and press Approve.

## Files the builder must reach
- `packages/db/schema/ai-hub.ts` (or a new `ai-knowledge.ts`), a hand-authored migration, `classification.ts`, `rls/registry.ts`,
  `packages/db/src/repo/` (new functions), `packages/db/src/audit/catalogue.ts` (+3; ceilings in
  `packages/db/tests/t402-s1b-catalogue.test.ts:95` and `t453-item-audit-catalogue.test.ts:23`: 456 on main; other unmerged
  branches add 2, 1, 1 and 1: report the number set).
- `packages/domain/src/ai/` (actions), `packages/domain/src/ask-erp/{tools,knowledge}.ts` + the chunker, field rules.
- `apps/erp/src/app/settings/ai-hub/` (section, actions), `apps/erp/tests/t412-destructive-census.test.ts` (one new destructive
  control: Retire; report the new numbers).
- `docs/decisions/CAPABILITY-MATRIX.md:174`: `manage_ai_hub` also covers the Knowledge section.
- `docs/GLOSSARY.md` only if a new name needs it. NO change to `knowledge.generated.json` or its four-source test.

## Tests (made-up text only; each with a fail-before by mutation)
- A staff person granted `use_ask_erp` gets `everyone` chunks only; a manager (holds `view_financial_reports`) gets `manager`
  chunks and never `owner` chunks; the owner gets all three. Mutation: drop the audience filter.
- Draft and retired documents are never returned to Ask ERP. Mutation: drop the status filter.
- Another organisation's documents are never returned (row security, through the real principal).
- An approved row cannot be edited (trigger); Replace makes a new draft and, on approve, retires the old row in one transaction.
- Each action refuses without `manage_ai_hub`; each writes its audit row with no body in it (scan the row for a marker string
  that is in the body).
- The chunker: headings become titles; no chunk over 1,200 characters; nothing is dropped.
- The `searchKnowledge` tool result for a manager includes a made-up manual sentence and its source title.
- The body appears in no log line and no redirect URL.
- AUDIT's three conditions: (1) the audience and status filters are proven at the REPO level and at the TOOL level, each with
  its own fail-before (drop the audience clause; drop the status clause); (2) assert on the request built for the provider that
  no document text is in the system text and that it appears only inside a tool result; (3) no cross-asker reuse: state in the
  report whether Ask ERP caches answers or keeps any server-side conversation state (discovery says the history lives only in
  the asker's browser); if any exists, its key includes the asker, with a test that an owner's answer is never served to a staff
  asker. Also prove that `ai_calls` and every request log hold no tool-result text (a marker string from a document body is in
  no row and no log line after a question).

## Gates
⚠ This task has a migration with CHECKs and a trigger: the FULL suite on a fresh gate database is the gate (CI on its own PR, an
allowed early PR). Before that: `npx tsc --noEmit -p apps/erp` exit 0; the new tests; `t641-*`, `t706-*`, `t640-*`; t402-s1b,
t453; t412; the cutover-classification and RLS-registry guards; `db:generate` is NOT used (DEF-242).

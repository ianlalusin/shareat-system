# Shareat System — Machine Handoff

**Read this first if you are a Claude Code session starting fresh on a new machine.**
You have no memory of the conversation that produced this repository. Everything you need
is written down. Work through this document top to bottom.

> **Ian:** on the new PC, clone this repo, open Claude Code in it, and type **`/handoff`**
> (or just say *"read HANDOFF.md and continue"*).

> **Plan change, 5 Dec 2026 (bible row 523):** ERP v2 goes live together with POS v2, store by store, Lipa first. No store runs ERP v2 with POS v1 for real, so every POS v1 bridge, mapping and pull is retired; the 06:00 v1 day import stays only as a testing aid until go-live (plan: `shareat-coord/specs/686-v2-together-retire-v1-bridges.md`). Ignore any older text here that says otherwise.

---

## 0. The 60-second orientation

**Shareat System is an accounting-correctness rebuild of an existing production ERP.**

The existing system (`ERP-rebuild`, live, in daily use by a Philippine restaurant business)
is backed by Firestore. Discovery found its accounting is structurally broken: **it has no
nominal ledger.** Revenue and expense are never posted as journal legs, a single-leg entry
is treated as "trivially balanced", and the income statement is a hand-maintained scan
list. Most other defects are downstream of that.

Shareat System re-platforms it onto **PostgreSQL** with real double-entry bookkeeping, keeping
Firebase only as an offline edge cache for clock terminals.

**`PROJECT_BIBLE.md` is the authority on this project.** Read it in full before doing
anything. It outranks your own preferences, any habit carried over from the old codebase,
and anything in this file. It carries a numbered decision log (§13, well past 200 rows and still
growing — ⛔ do not copy a count into any other document; that is how this file came to claim 67),
the ten accounting invariants,
and the landmines that must never be repeated.

**Three rules you must not break, ever:**

1. **`ERP-rebuild` is READ-ONLY.** It is live, it is owned by someone else. Never modify
   it, never branch it, never run `git` in it. Read it for reference only.
2. 🚫 **NEVER BUILD ON EITHER DROPLET — AND KNOW WHICH IS WHICH (DEF-238).** No `next build`,
   no compile step, on **`159.223.46.224`** (⭐ **our production host** — `erp2.shareat.net`, the
   `shareat-erp` service) or on **`159.223.78.207`** (the **old shared** droplet — ERPNext + the
   POS archive DB; this project has never run there). Both have 4 GB RAM; a build OOMs either.
   Builds run in CI. ⚠️ Until 2026-09-08 this rule named only the old box and called it "the
   production droplet", so obeying it as written told you nothing about the machine that
   actually serves the app.
3. **Never touch `webapps\inactive projects`** if it exists on this machine. Retired work.

---

## 1. Install the toolchain

Check what is already present before installing anything:

```bash
git --version
node --version      # need 20+; CI uses 22
npm --version
gh --version        # GitHub CLI — optional but useful
```

Install what is missing (Windows, via winget):

```bash
winget install --id Git.Git -e
winget install --id OpenJS.NodeJS.LTS -e
winget install --id GitHub.cli -e
```

Then authenticate GitHub CLI (Ian does this, interactively):

```bash
gh auth login
```

---

## 2. Set up the workspace

**Convention: all repos live side by side in a `webapps` folder.** Keep this layout —
paths in the docs assume it.

```
C:\Users\<you>\webapps\
    Shareat System\           ← this repo (the work)
    ERP-rebuild\     ← reference only, READ-ONLY
```

### 2a. Clone this repo

```bash
mkdir -p ~/webapps && cd ~/webapps
git clone https://github.com/ianlalusin/Shareat System.git
cd Shareat System
```

### 2b. Clone the reference repo — REQUIRED

**You cannot do this work without ERP-rebuild present.** Every discovery document cites
`file:LINE` references into it, Phase 1 needs its journal builders and chart of accounts,
and the ETL reads its data model. Note the repo is named **`studio`**, not `ERP-rebuild`,
and the working branch is **`upgrade-next16`**, not `main`:

```bash
cd ~/webapps
git clone https://github.com/ianlalusin/studio.git ERP-rebuild
cd ERP-rebuild
git checkout upgrade-next16
```

> ⚠️ **Do not run `npm install` in ERP-rebuild, do not start its dev server, do not
> modify a single file.** You are cloning it to *read* it. It is a live production system
> maintained by someone else.

The parts you will actually read:

| Path | Why |
|---|---|
| `src/lib/financial/journal/builders/` | Pure journal builders — Phase 1 reuses these behind an adapter |
| `src/lib/financial/ACCOUNTING_BLUEPRINT.md` | The stated accounting intent |
| `AGENTS/ERP Guardian/SCHEMA_MAP.md` | 1,000-line Firestore schema map |
| `AGENTS/ERP Guardian/OPEN_CONCERNS.md` | Known defects, 951 lines |
| `AGENTS/ERP Guardian/DECISION_LOG.md` | Why things are the way they are |
| `docs/MARIADB_REBUILD_PLAN.md` | A prior relational-rebuild plan; Shareat System adopts most of it |
| `src/lib/actions/*.actions.ts` | 144 modules of business logic to port |

---

## 3. Install PostgreSQL

> **EDB no longer ships Windows installers.** The postgresql.org download table shows
> "Not supported" for every Windows row. Use `winget`; the package is published by the
> PostgreSQL Global Development Group.

### 3a. The version is **18** — already decided

Local, CI, and production must all be the **same major version**, so a query that works
in dev cannot fail elsewhere. The project is pinned to **PostgreSQL 18**: CI runs
`postgres:18` (`.github/workflows/ci.yml`), bible §4.1 specifies 18, and DigitalOcean
Managed Postgres supports 18. Do not install 16 or 17.

The deciding reason for 18 is **native `uuidv7()`** — bible §4.2 rule 1 wants v7 UUIDs for
primary keys, and on 16 that needs an extension or app-side generation.

When the DigitalOcean Managed cluster is created (§6 Task 2), select **18** there too.
Changing the project's major version is a bible amendment (§14), not a setup-time
choice. *(See bible §13 row 70, which supersedes rows 69 and the original "likely 17".)*

### 3b. Install it

```bash
winget install --id PostgreSQL.PostgreSQL.18 -e --interactive
```

`--interactive` opens the wizard, which matters — you set the port and password there
rather than passing a password on a command line into shell history.

**In the wizard:**

| Setting | Value |
|---|---|
| **Port** | **`5435`** ← *not* the default 5432, and *not* 5433 (already bound by another project's container on this machine). Deliberate: nothing else is disturbed |
| Password | For the `postgres` superuser. Ian keeps this; it goes in `.env.local` |
| Components | PostgreSQL Server + Command Line Tools (pgAdmin optional) |
| Stack Builder | Skip |

**Verify in a NEW terminal** (PATH changes need a fresh shell):

```bash
psql --version
```

If not found, add `C:\Program Files\PostgreSQL\18\bin` to PATH and reopen the terminal.

**Fallbacks if winget misbehaves:** Docker (`docker run -d --name shareat-system-pg -e POSTGRES_PASSWORD=... -p 5435:5432 postgres:18`)
or WSL2 Ubuntu (`sudo apt install postgresql-17`). Linux builds are still published.

### 3c. Create the databases

```bash
psql -U postgres -p 5435 -c "CREATE DATABASE shareat_dev;"
psql -U postgres -p 5435 -c "CREATE DATABASE shareat_test;"
```

`shareat_test` is **truncated between test runs**. The integration-test guard refuses any
database whose name lacks `_test`, so this naming is load-bearing.

---

## 4. Configure and verify

```bash
cd ~/webapps/shareat-system
cp .env.example .env.local
```

Edit `.env.local`. **`.env.example` is the full contract** — every variable is documented
there, and startup fails loudly with a readable list if any required one is missing
(this is deliberate; see bible §7 rule 9).

Minimum to get running locally:

```
DATABASE_URL=postgresql://postgres:<password>@localhost:5435/shareat_dev
TEST_DATABASE_URL=postgresql://postgres:<password>@localhost:5435/shareat_test
SESSION_SECRET=<generate: openssl rand -base64 48>
```

Firebase values can stay blank until the auth bridge is wired in Phase 0 T-006.

> **Never commit `.env.local`.** It is gitignored. Never paste secrets into chat.

### 4a. A local database you can actually sign into (2026-09-26)

PIN sign-in has two layers (T-304): a **terminal** (a Firebase email/password account, linked to a
store) and then a person's PIN. A fresh `shareat_dev` has neither. Rebuild it the way it was rebuilt
on 2026-09-26:

1. Migrate an empty `shareat_dev`: `npm run db:migrate`.
2. `SYSTEM_DATABASE_URL` = the same value as `DATABASE_URL` (the scripts refuse without it), then
   `npx tsx scripts/bootstrap-org.ts --code=shareat --name=Shareat "--admin=<your name>" --store-code=LIP --store-name=Lipa --pin=<6 digits> --confirm`.
3. `npm run dev:seed` — the four dev people and their PINs (`scripts/dev-seed.ts` `SEED_PEOPLE`).
4. **Ian** creates the terminal account in the Firebase console (project `NEXT_PUBLIC_FIREBASE_PROJECT_ID`),
   then `npm run provision-terminal -- --store=LIP --uid=<uid> --confirm`.
5. Link your own email: insert a `person_credentials` row (`kind='firebase'`, `external_id` = your uid)
   for your person, or do it from the staff credentials screen once signed in by PIN.

Record the terminal email/password and uids in `.env.local` (`DEV_TERMINAL_*`, `DEV_IAN_*`), never
in chat or git. In the browser, a human connects the terminal once ("Connect this terminal"); an
agent never types that password. **Signing out drops the terminal connection** — tell agents doing
screen tests never to sign out.

### Verify everything works

```bash
npm ci
npm run typecheck          # must be clean
npm run test               # 32 unit tests must pass
npm run test:integration   # needs shareat_test to exist
npm run build              # must succeed
```

Then run it:

```bash
npm run dev                # http://localhost:9008
```

Check `http://localhost:9008/api/health` — it should report the database reachable.

> **Port 9008 is reserved for Shareat System.** Other repos own 9002–9007 and 8000. Never pass a
> different `-p`.
> **Stop the dev server before `npm run build`** — the build overwrites the `.next` the
> dev server is serving, producing unstyled pages and phantom errors on untouched files.

---

## 5. Where the project actually stands

### Done — Phase 0 scaffold, CI green

Next.js 16 + TypeScript + Tailwind on 9008 · Drizzle + forward-only migration runner ·
Vitest split into unit and integration projects · GitHub Actions running typecheck, unit,
migrations, integration against a real Postgres, and build — **all passing**.

Four foundation modules encoding v1's worst landmines as code:

| Module | What it prevents |
|---|---|
| `packages/core/src/money.ts` | v1 stored every peso as a JS float. Integer centavos behind a string type; `0.1 + 0.2` sums to exactly `0.30`; `allocate()` never loses a centavo; zero is a value, not "unset" |
| `packages/core/src/datetime.ts` | v1 had four date idioms, one unpinned, putting PH times 8h behind on the server. One `Asia/Manila` helper, one business-day definition |
| `packages/core/src/env.ts` | v1 shipped a deploy with blank env vars; its passcode secret fell back to a public value and failed OPEN. Fail-closed, no defaults on secrets |
| `packages/core/src/logger.ts` | Silent failure is v1's defining pathology. Structured, redacting, with `jobResult()` so a background job can never report a bare "done" |

### ⭐ RESUME POINT — DO NOT READ A STATUS OUT OF THIS FILE

⛔⛔ **THIS SECTION IS A HISTORICAL SNAPSHOT, FROZEN AT 2026-08-25, AND IT IS KEPT ONLY BECAUSE THE
FOUNDATION IT DESCRIBES IS STILL TRUE.** It said *"T-122 in flight"* for weeks after the project
reached T-311 — a **present-tense claim nobody edited**, which is exactly the failure `PROJECT_BIBLE.md`
§13 row 204 now names. ⭐ **The fix is not to re-type today's numbers here; it is to stop keeping a
second copy at all.** A count written into a second document is a fact that will rot.

**For the CURRENT state, in this order — all three are maintained, this file is not:**

| Question | File |
|---|---|
| What happened last session, and what do I pick up? | ⭐ **`docs/HANDOFF-TODAY.md`** — rewritten every wrap-up, and it carries a paste-ready cold-start prompt |
| What is done, in flight, and reserved? | **`docs/ROADMAP.html`** |
| What is broken, and what was decided about it? | **`docs/DEFECTS-REGISTER.md`** |
| Why is it built this way? | **`PROJECT_BIBLE.md` §13** — the decision log |

**What the snapshot below still gets right:** the ledger core, the migration harness, the reports-as-views
rule and Wave 0's three self-enforcing guards are all still standing and still describe the foundation
accurately. **What it gets wrong is only the *in-flight* line and the *next actions*.** Read it as
architecture, never as status.

| | |
|---|---|
| **Ledger core** | Schema, 93-account chart, every rule a DB constraint or trigger, `postEntry` (draft-first, idempotent), `reverseEntry`, subledger party, **41 machine-verified posting patterns** |
| **Migration harness** | Run ledger, append-only content-hashed landing, quarantine, reconciliation. **19,358 real v1 documents landed** and audited |
| **Reports** | `v_trial_balance`, `v_income_statement`, `v_account_balance` — **views, never maintained tables** — plus two screens on 9008 |
| **Wave 0** | **T-119** cutover classification + purge · **T-120** Row Level Security · **T-121** roles, grants, `authorize()`. **All three enforce themselves with build-failing guards** |
| **T-122 (in flight)** | Schema, migration, routing and the domain layer are **committed and green**. **Remaining: the integration tests and the `apps/erp` screens** |

⛔ **The "next actions" that stood here — finish T-122, then T-123 — were completed long ago and
the line was never edited.** It has been removed rather than updated, because the next action is a
moving fact and this file is not maintained. ⭐ **`docs/HANDOFF-TODAY.md` § "Pick up here" is the
answer, always.** `docs/plans/phase-2-source-documents.md` remains the correct sequence document for
Phase 2 itself.

### ⚠️ What a fresh session must know before touching anything

**Three build guards will fail you, and that is them working.** Adding a table without (a) a
cutover classification, (b) an RLS scoping declaration, or adding a capability without a decision
for all four roles — **fails `npm test` with an actionable message.** Answer them; never add a
permissive default.

**The decision log is where the reasoning lives — §13 of the bible, 120 rows.** Twenty landed on
24–25 August alone. The ones that most change how you build:

| Row | |
|---|---|
| **106** | **v2 always assumes a ZERO starting point.** No historical data is migrated, ever |
| **112** | Org isolation is **Postgres RLS**, not application filters |
| **114–116** | Four-level access; store scope is **rows, never a bypass**; fallback decided at grant time |
| **118** | **Prefer the design that REMOVES a problem over the one that MANAGES it** |
| **119** | A delivery books AP **directly**; no GRNI, no delivery→expense link |
| **120** | A capability answers *“what may you do”*, never *“to whom”* |

**The four reference repos are READ-ONLY**, and `ERP-rebuild` is the OLD live system despite its
name. Read them freely as **requirements**; never write.

**Ian's outstanding items** are in §6 below — the December count is the one with a real deadline.

### Commands you will actually use

```bash
npm run dev                 # 9008 — /reports/trial-balance and /reports/income-statement
npm run db:migrate          # applies to DATABASE_URL; point it at TEST_DATABASE_URL for the test db
npm run typecheck && npm test && npm run test:integration
npm run capture -- --store <id> --collection journal          # COUNTS ONLY. --fetch to read
npm run audit -- --as-of 2026-08-24                           # regenerates the v1 audit
```

**`npm run capture` reads LIVE production Firestore.** It counts by default and reads nothing
without `--fetch`. Credentials are read-only service accounts in `secrets/` (gitignored) —
see `secrets/README.md`. `npm run audit` reads Postgres only and can never touch production.

### Read these before writing code

| Document | What it gives you |
|---|---|
| **`PROJECT_BIBLE.md`** | **The authority.** Read fully. |
| `docs/BACKEND-ORIENTATION.md` | How the layers fit; a traced request end to end |
| `docs/plans/phase-1-accounting-spine.md` | What to build next |
| `docs/decisions/COA-ALIGNMENT.md` | The chart of accounts, mapped from v1 and approved |
| `docs/decisions/ADR-002-infrastructure-and-auth.md` | Hosting, database, auth |
| `docs/discovery/01…08` | Eight reports on the existing system |

---

## 6. Ian's outstanding tasks

| | Task | Why it matters |
|---|---|---|
| ⏰ **1** | **Book July + August 2026 depreciation in v1** — Inventory → Assets, per store, per month | The scheduler is not running (DEF-044, confirmed). Net income and net fixed assets are **overstated and compounding**, and these figures feed the 2026 close and therefore the opening balance |
| ☐ 2 | Decide **open decision 9** — opening inventory at zero, or at counted value | If counted: a **valued physical count on 31 December 2026** is required and cannot be reconstructed afterwards |
| ☐ 3 | Decide **open decision 10** — assets at cost+accumulated, or at net book value | Either way, **remaining useful life** must come across or v2 cannot depreciate anything |
| ☐ 4 | Confirm the **hub** service account is `roles/datastore.viewer` | The ERP one is verified. The Admin SDK bypasses Firestore rules, so the IAM role is the only control |
| ☐ 5 | Create the DO Managed Postgres (SGP1, same VPC, trusted source = droplet) | Production only — **not** Phase 1 work |

> **December is one calendar entry with three jobs:** the valued stock count, the asset
> verification, and the **final v1 depreciation run**. That last one lands directly in the opening
> balance and is the one most likely to be forgotten in a handover week.

## 7. What did NOT come across from the old machine

Be aware of these gaps — do not assume the previous environment:

- **Global `~/.claude/CLAUDE.md`** (workspace conventions, the reserved-port table) is
  machine-local. Ian may want to copy it. The essentials are in this file and in the bible.
- **Persistent agent memory** from the old machine is gone. This repo's documents are the
  memory — that is exactly why so much was written down.
- **`node_modules`** — run `npm ci`.
- **`.env.local`** — never committed. Recreate it from `.env.example` (§4).
- **Other repos** in the old `webapps` folder are unrelated to Shareat System.

---

## 8. How work gets done here

From bible §3 — this is not optional:

- **Opus plans, Sonnet implements.** No Sonnet agent starts without a written task spec
  in `docs/tasks/`. No plan is written without discovery evidence behind it.
- **Ian states WHAT is needed; the agent decides HOW** (§0.1). A literal reading of an
  instruction is not automatically the correct execution of it.
- **Brainstorm before executing** (§0.2) — name the industry-standard pattern first.
  Boring and standard beats clever and bespoke.
- **Push back** (§0.4). Tell Ian if scope is too large, a decision was wrong, or something
  should not be built. Explicit permission, therefore an obligation.
- **The four verbs** (§1.2): duplicate what's good, correct what's wrong, add what's
  missing, delete what's not needed and redundant.

**Definition of done** (§9): typecheck clean · unit tests pass · integration tests pass
against real Postgres · smoketested in the running app · build succeeds (dev server
stopped first) · self-reviewed · committed · bible amended if a decision was made.

---

## 9. Your first actions on the new machine

1. Read **`PROJECT_BIBLE.md`** in full. Do not skip it.
2. Confirm the toolchain (§1) and that **both repos** are cloned side by side (§2).
3. Walk Ian through installing PostgreSQL (§3) — this is the one thing that blocks work.
4. Create `.env.local` and run the verification suite (§4). **Report the actual results**,
   including anything that fails.
5. Read `docs/plans/phase-1-accounting-spine.md`.
6. Write the task spec for **T-101** (core schema) into `docs/tasks/`, following the
   format in bible §3.3, and confirm the approach with Ian before implementing.

Report honestly. If a step fails, say so with the output — do not paper over it. Silent
failure is the specific pathology this entire project exists to eliminate.

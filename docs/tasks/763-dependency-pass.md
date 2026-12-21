# T-763 — dependency pass (the package warnings GitHub now shows)

**Status (21 Dec 2026):** shipped, PR #607. **Earlier:** spec, AUDIT-approved 20 Dec with one correction to the zod rule (folded in). **Branch:** `chore/t763-dependency-pass`. **Register:** DEF-1069. **Why now:** the repository's dependency
alerts were switched on 20 Dec 2026 and opened 90 alerts (7 critical, 47 high, 27 medium, 9 low; 33 runtime, 57 build-time).
AUDIT asked for this pass and set its order and its close rule.

## The goal
No critical or high alert is left that can be reached from an app we ship. Every alert ends in one of three states, with
evidence: **bumped** (the patched version is installed), **removed** (the thing that pulled it in is gone), or **not reachable**
(we never call the weak code; one line of proof; BOSS dismisses it on GitHub as "vulnerable code not used").

## The facts (20 Dec, origin/main 2261c20a3; from the lockfiles, `npm ls` not run)
| Package (installed) | Patched | How it gets in | Runs where |
|---|---|---|---|
| `drizzle-orm` 0.38.4 | 0.45.2 | DIRECT, `packages/db/package.json` | server |
| `zod` 3.25.76 | 4.6.6 (no 3.x fix) | DIRECT, `packages/core/package.json` | server and browser |
| `websocket-driver` 0.7.5 | 0.8.3 | `firebase` > `@firebase/database` > `faye-websocket` | server-side build of the web SDK |
| `@grpc/grpc-js` 1.14.4 and nested 1.9.16 | 1.14.5 / 1.13.6 | `firebase-admin` chain; nested one via `firebase` > `@firebase/firestore` | server |
| `fast-xml-parser` 5.11.0 | 5.12.1 | `firebase-admin` > `@google-cloud/storage` | server |
| `protobufjs` 7.6.5 | 7.6.6 | `firebase-admin` chain | server |
| `uuid` 9.0.1 | 11.1.1 | `firebase-admin` chain | server |
| `semver` 7.8.5 | 7.8.6 | `next` > `sharp`, `firebase-admin` > `jsonwebtoken`, `@capacitor/cli` | server / build |
| `source-map-js` 1.2.1 | 1.2.2 | `postcss` (also `next`'s own copy) | build |
| `vite` 8.2.2, `@vitest/mocker` 4.1.11 | 8.2.5 / 4.1.12 | `vitest` | tests only |
| `tar` 6.2.1, `cross-spawn` 7.0.6, `glob` 9.3.5, `minimatch` 8.0.7 | 8.0.2 / 7.1.1 / 14.0.6 / 11.0.8 | `@capacitor/cli` | phone-app build only |
| `postcss-selector-parser` 6.1.4 | 6.1.5 | `tailwindcss` | build |
The same packages repeat in `firebase/package-lock.json` (rules-test tooling, 13 alerts, all build-time) and in
`spike/firestore-two-lane/package-lock.json` (20 alerts).

## Rulings
1. **Order (AUDIT):** (a) what ships at runtime from the root lockfile; (b) build and test tools in the root lockfile;
   (c) the `firebase/` and `spike/` lockfiles.
2. **No major-version jump of a DIRECT dependency in this task.** `drizzle-orm` 0.38 to 0.45 and `zod` 3 to 4 each touch the
   whole codebase. `drizzle-orm`: the builder proves reachability (ruling 4); if it IS reachable, STOP on that item and report:
   it becomes its own task. `zod`: fixed IN this task without the upgrade, by bounding the schemas (ruling 4).
3. **Everything else is bumped by the smallest means that works, in this order:** `npm update <name>` when the patched version
   is inside the range the parent already allows; else bump the parent (`firebase`, `firebase-admin`, `vitest`, `tailwindcss`,
   `postcss`) within its current major; else one `overrides` entry in the root `package.json` with a comment line in the PR
   body saying which alert it answers and when it can be deleted. Never an override that crosses a major version of the
   overridden package unless the parent's own range allows that major (report instead). `@capacitor/cli` stays on its major.
4. **Reachability, written down per alert (file:line or "no caller"):**
   - `drizzle-orm` (identifier escaping): list every `sql.identifier(`, `sql.raw(`, dynamic `.as(`, and any table or column
     NAME built from a variable in `packages/db/src` and `packages/*/src`. Reachable only if a name can come from a request.
     AUDIT judged this not reachable on 19 Dec (S-21); re-check against the code as it is now.
   - `zod` (AUDIT read the advisory: an array schema with no length limit keeps one error object per failing element, with
     no ceiling). A body-size cap alone does NOT rule it out: a 1 MB body is about half a million tiny elements. The test:
     every `z.array`, `z.record` and `z.set` that untrusted input can reach EITHER has `.max(n)` (for a record: a bounded key
     count by `.refine` or a pre-check) OR sits behind a body cap of 64 KB or less that runs before the parse. The fix is in
     this task: add `.max()` to each reachable unbounded one, the number taken from the real business ceiling of that list
     (an existing field rule or limit where one exists; say where each number came from), with one test per schema family
     that an oversized array is refused. List every schema found: file:line, reachable from where, the cap chosen.
     If there are more than about ten to change, do the ones on public (signed-out) routes here and report the rest as a
     follow-up; do not stop the pass.
   - `drizzle-orm`, added by AUDIT: also grep for any map from request input to a column object (a sort or filter column
     taken from the query string). An allow-list map of fixed keys to columns is safe; a name built from a string is not.
   - `websocket-driver` (a SERVER receiving client frames): we never accept WebSocket connections; show that no code calls
     `faye-websocket`'s server side and that `@firebase/database` is not imported by any shipped file. Bump anyway if (3) allows.
   - `@grpc/grpc-js` (`getAuthContext`, server error text): we run no gRPC server; show no `new Server(` / `grpc.Server`.
   - `@grpc/grpc-js`: the fixed versions are inside the same major, so take the update as well.
   - `uuid`: NO override across its major (it would sit under `firebase-admin`). Judge on reachability: grep our code for
     uuid `v3`, `v5` or `v6` called with a buffer argument; dismiss with that reason if none.
   - `fast-xml-parser`, `protobufjs`, `semver`: patch bumps inside range; take them.
   - Build-time packages: "never runs on the server or a phone" is the reason, stated once per package with the chain.
5. **`spike/firestore-two-lane/` is deleted** (AUDIT: "delete if dead"). Nothing outside it imports it; it was last changed
   on 14 Nov 2026. Docs that cite it keep the citation and gain "(removed in T-763; last present at commit <id>)". Its
   `.gitignore` lines and the `README.md:98` sentence are updated. This closes its 20 alerts.
6. **`firebase/package-lock.json`:** `npm update` inside `firebase/` for the same packages; the rules tests must still pass.
7. **The lockfile stays honest:** after the changes, a clean `npm ci` at the root (and in `firebase/`) must succeed, and the
   report gives `git diff --stat` for each lockfile and each `package.json`. No `--force`, no `--legacy-peer-deps`.
8. **Not in this task:** the drizzle and zod major upgrades; a CI step that fails on new alerts; Dependabot version-update
   PRs; any change to application code beyond what a bumped package forces (if a bump forces a code change of more than a
   few lines, STOP on that package and report).

## Close rule (AUDIT)
- BOSS, after AUDIT has read the table: dismisses each "not reachable" alert on GitHub with the reason "vulnerable code not
  used" and the one-line proof as the comment. Bumped and removed alerts close by themselves when the PR merges.
- One register row, DEF-1069, neutral wording: counts before and after, the packages bumped, the packages judged not
  reachable and why in a few words, and the two deferred major upgrades with their task numbers if any were opened.

## For Ian
- The `spike/` folder (an old experiment from November) is deleted. It stays in the project's history.
- The two big upgrades (`drizzle-orm`, `zod`) are NOT done here unless the check shows they are needed; each would be its own
  job with a full test run.

## Gates
The FULL CI suite on this branch's own PR (a dependency change breaks far-away code; a partial run proves nothing). Before
that, on the builder's machine: clean `npm ci`; `npx tsc --noEmit -p apps/erp` and `-p apps/customer` exit 0; the full unit
run; the `packages/db` and `packages/domain` integration projects on a scratch database; the `firebase/` rules tests if the
emulator is available (say so if not); `npm run build` is NOT run on a server, and locally only if no dev server is up.

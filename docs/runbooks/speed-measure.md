# Speed measurement (T-703)

Goal: one ranked list from real use - slowest pages, slowest actions, slowest queries, memory at peak on the 4 GB box
(`159.223.46.224`, `erp2.shareat.net`). T-704 (fix the top five) is specced only from it.

> **Nothing here builds anything on the droplet.** The timing lines come from the deployed artifact; the rest is already
> switched on by BOSS (R5). This page says what is running and how to read it. Run only the READ commands unless told otherwise.

## 1. What is running (already done by BOSS)

| What | Where | Does |
|---|---|---|
| Request timing lines | the app itself (this PR) | One JSON log line per page render and per server action, written to `/var/log/shareat/erp.log` (systemd `StandardOutput=append`) |
| `pg_stat_statements` | production Postgres | Per-statement totals: calls, total/mean time, rows. Read it, never reset it mid-window |
| Memory sampling | `/etc/cron.d/shareat-memsample` runs `/usr/local/bin/shareat-memsample.sh` every 5 minutes | `free -m` + the service's RSS, appended to a log file for 7 days |
| Auto-off | `/usr/local/bin/shareat-speed-off.sh`, on **19 Dec** | Saves `/var/log/shareat-top-queries.csv` (top statements), then switches the sampling off |

Kill switch for the app lines (no deploy): set `SPEED_LOG=0` in the service environment and restart. Default is on.

## 2. The app lines

One line per request, fixed fields only (`packages/core/src/speed.ts` builds it from a fixed list - a person's name, a form value, a
query value or a cookie cannot be added):

```json
{"level":30,"app":"shareat-system","speed":1,"kind":"page","name":"/reports/sales","ms":412.7,"store":"<store uuid>","cred":"pin","outcome":"ok","stmts":23,"dbMs":188.4,"msg":"speed"}
```

| Field | Meaning |
|---|---|
| `kind` | `page` or `action` |
| `name` | Page: the route with ids folded (`/expenses/[id]`). Action: the page it was posted from + `#` + first 12 chars of Next's action id (`/admin/stores#a1b2c3d4e5f6`). Never a query value |
| `ms` | From the session gate (`requireSession`) to the response being finished (`after()`). Includes the session lookup; excludes anything before the gate (proxy, route match). `null` on an `error` line |
| `store` | The store a terminal session is bound to; `null` for a browser session |
| `cred` | `pin` / `firebase` / `biometric` - the session kind. The session does not carry a role and a lookup per request was ruled out, so this is the nearest thing free of cost |
| `outcome` | `ok`; `refused` = the page showed a refusal card, the action answered with an error banner, or the visitor was sent to sign in; `error` = the request threw (from `onRequestError`: route and kind only, no timing, no message) |
| `stmts` | Statements run on the app's connections during the request (BEGIN/COMMIT and the principal set-up count) |
| `dbMs` | Time spent inside `withOrgPrincipal` / `withActorPrincipal` transactions during the request. The sign-in/auth transaction is not included |

Limit to know: action names are ids. Map an id to a file with `.next/server/server-reference-manifest.json` from the same
release artifact (`workers` lists the file per id) or by the page it was posted from.

## 3. Reading it

```sh
# on your own machine (the speed lines are in the ERP log file on the droplet; read-only)
ssh root@159.223.46.224 'grep "\"speed\":1" /var/log/shareat/erp.log' | node scripts/speed-report.mjs
node scripts/speed-report.mjs --top 20 --json < saved.log      # machine-readable, from a saved copy
```

Prints: top 20 pages and top 20 actions by p95 and by total time (count, p50, p95, max, total ms, average and max statements,
refused, errors), and the pages with the most statements per request. Save the raw log first (`> speed-YYYY-MM-DD.log`) - the log file can be rotated.

> 20 Dec 2026: the `deploy` user is refused for an interactive read (publickey); `root@` works. A file saved from PowerShell with `Out-File` or `>` carries a BOM and CRLF: strip both before `speed-report.mjs`.

Statements (after the window):

```sh
cat /var/log/shareat-top-queries.csv            # written by shareat-speed-off.sh on 19 Dec
# or, while still on:  psql ... -c "select calls, round(total_exec_time) total_ms, round(mean_exec_time::numeric,1) mean_ms, left(query,120) from pg_stat_statements order by total_exec_time desc limit 20"
```

Memory peaks: the memsample log (path is in `/usr/local/bin/shareat-memsample.sh`). Read-only pull (prints the log, or the script that names it): `ssh root@159.223.46.224 'cat /var/log/shareat*mem* || cat /usr/local/bin/shareat-memsample.sh'`. Read the highest `used` and the highest
service RSS, and the time of day they fall at; compare with the busiest hours in the speed lines. A box that is near 4 GB at
peak needs a memory fix before a speed fix.

## 4. After 3-7 days

BOSS runs the report + the query top 20 + the memory peaks, writes the ranked list into `docs/tasks/704-fix-top-five.md`, and specs
the five fixes from it. Loading skeletons (`loading.tsx`) for the pages the list names are part of T-704.

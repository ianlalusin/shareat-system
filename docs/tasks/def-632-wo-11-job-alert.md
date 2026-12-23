# WO-11 | DEF-632 | A failed night job tells someone | GO
Goal: when a scheduled job fails on the server, one short alert is sent. Today nobody is told.
Branch: `antigravity-11-job-alert`.
Read: docs/ops/*.service and *.timer, docs/ops/provision.sh, docs/ops/README.md (the jobs), scripts/lib/backup/heartbeat.ts.
Create: `docs/ops/shareat-job-failed@.service` (oneshot, same user and hardening as its neighbours). It POSTs one line, the failed unit's name and the time, to `$JOB_ALERT_URL/fail` with curl and a 10 s limit. Empty or unset: log "no alert address set", exit 0. Never send log text, addresses or secrets.
Change: add `OnFailure=shareat-job-failed@%n.service` to every service that has a matching `.timer`. provision.sh installs the template and enables nothing. README.md: what it is, that Ian sets JOB_ALERT_URL, how to try it once. Fix comments that say "the host's mailer speaks up". DEF-632 row: fixed in code, live once the address is set and the units are reinstalled.
Not: the long-running services (erp, customer, firestore-relay), scripts, workflows.
Test first: `tests/unit/job-failure-alert.test.ts`: every service with a `.timer` has the OnFailure line; the template does not; the template names no secret. Follow an existing test that reads docs/ops.
Run: that test, plus every unit test that reads docs/ops (`git grep -l "docs/ops" tests/unit`).
Done: a new timer job without the line turns the test red.

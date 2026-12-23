# WO-19 | DEF-632 | The job alert re-arms itself | GO | 15 minutes
Goal: a second failed job also sends an alert. The alert service (healthchecks.io) e-mails only when a check CHANGES to Down, so a check left Down stays silent.
Branch: `antigravity-19-alert-rearm` from origin/main.
Change only: `docs/ops/shareat-job-failed@.service` (after the `/fail` POST succeeds, wait 5 seconds, then one plain request to the bare address, which turns the check Up again; if the `/fail` POST failed, do not send it), its paragraph in docs/ops/README.md (also: set the check's period to 365 days, or it reports "late" by itself), `tests/unit/job-failure-alert.test.ts`.
Tests first: the order is fail then plain; a failed first request sends no second one; an empty address sends none; TimeoutStartSec still covers both.
Run: every unit test that reads docs/ops.

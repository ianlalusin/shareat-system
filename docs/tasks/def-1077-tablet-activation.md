# DEF-1077 — Activate pasted-token clock terminals on first punch

## Cause
The new QR/cookie tablet path (`packages/domain/src/attendance/tablet-clock.ts`) stamps `activatedAt` inside `exchangeClockToken`. The older paste-the-code path (`apps/erp/src/app/attendance/terminals/actions.ts`) hands the one-time Firebase custom token directly to the admin, so nothing ever called `activateTerminal` for those tablets — leaving them stuck in `never_paired` / "Clock-in not finished" even after punching.

## Fix
In `packages/domain/src/sync/ingestor.ts`, once a punch passes the unknown-device, revoked-device, and store-mismatch checks, stamp `activateTerminal(tx, { terminalId: terminal.id })` if `!terminal.activatedAt` (right before `touchLastSeen`). Safe and idempotent; does not activate a terminal just because an admin minted a token.

## Files touched
- `packages/domain/src/sync/ingestor.ts`
- `packages/domain/tests/unit/def1077-terminal-activation.test.ts`

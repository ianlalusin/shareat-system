# T-663 C-01 - the POS send queue stops silently (DEF-985)

Source: shareat-audits `audit-2026-11-30-masked-errors.md`, C-01. Bible §13 row 546.

## Fault
`drain` stops on an HTTP refusal (400/403/413/5xx, a 409 that is not `POS_PAIRING_MISMATCH`) or a `retry` answer. Only 401 was handled. The report's
`status` was dropped, the server's `error` sentence never read, the pill stayed "Online", the unsent warning showed offline only, and a throw inside `drain`
became an unhandled rejection from `void drainNow()`. Result: the same batch failed every 10 s and every sale behind it sat unsent, unseen.

## What was done
- `SendOutcome` (http) and `DrainReport` gain `message?` (server sentence). `drain-send.ts` reads the answer's `error`; `outbox.ts` puts it on the report (a `retry` report takes the first retry result's `error`).
- New pure `_shell/send-stuck.ts`: `stuckFromReport` (http except 401, or retry; never empty/network), `isStuck`, `stuckBannerText` ("N sale(s) not sent: {sentence}. Tell a manager."; fallback "the server refused them (code {status})"), `settleDrain` (a drain throw becomes a sentence), `storageFaultText`.
- `use-device-sync.ts` keeps `stuck` (last report) and `storageFault`; `refreshPending` and `drainNow` no longer reject.
- `PosShell.tsx`: warning pill ("Not sending · N waiting"), banner, storage-fault banner. `status-pill.ts`: `stuck` wins over "Sending…". `unsent-total.ts`: warning also when online and stuck.
- 401 keeps its un-paired handling; network keeps the offline band; nothing says "internet" unless the stop is network.

## Tests
`_shell/send-stuck.test.ts` (pill per stop reason, banner text, unsent warning online, drain throw caught, sentence kept by `makePosSend`); `lib/pos-device/outbox.test.ts` (message on the report).

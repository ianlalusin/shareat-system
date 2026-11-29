# T-661 — the shell also builds an ERP v2 APK

**Goal (Ian, 30 Nov):** put the ERP v2 app on the fleet as an APK, from the existing `apps/pos-shell`. Second app: id `net.shareat.erp2`, name "SharEat ERP", opens `https://erp2.shareat.net` (navigation limited to erp2.shareat.net). Same source, same signing secrets, same workflow.

## The three edits
1. `apps/pos-shell/capacitor.config.ts`: `SHELL_TARGET` (`pos` default, `erp`) read at `cap sync` picks appId / appName / server URL. Unknown value throws. Emulator mode kept (`/pos` for pos, `/` for erp).
2. `apps/pos-shell/android/app/build.gradle`: `applicationId` from `-PappId` (default `net.shareat.erppos`); `app_name` and `title_activity_main` come from `resValue` using `-PappName` (default "SharEat POS"). Those two strings were removed from `res/values/strings.xml`; the emulator build type sets its own " TEST" names (its `strings.xml` is deleted). `namespace` and the Java package stay `net.shareat.erppos`.
3. `.github/workflows/pos-shell-build.yml`: matrix `target: [pos, erp]`, `fail-fast: false`, concurrency per target at job level, artifacts `pos-shell-<run>.apk` and `erp-shell-<run>.apk`. Signing gate and versionCode unchanged.

Tests updated: `t532-s2-pos-shell-config`, `t532-s3-pos-shell-workflow`.

## Out
No printer changes, no new native code, ERP pages unchanged, no new app folder. The thermal printer plugin ships in both APKs (unused by erp).

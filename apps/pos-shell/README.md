# apps/pos-shell

T-532 S2. The Android shell (`net.shareat.erppos`, "SharEat POS") that opens `https://erp2.shareat.net/pos`. No web build: the ERP serves the screens; the APK is rebuilt only when native code changes. The printer bridge (`window.ShareatPrinter`) lives in the ERP (`apps/erp/src/lib/pos-print/native.ts`).

- `android/app/src/main/java/net/shareat/erppos/ThermalPrinterPlugin.java` was copied from the old Firebase POS app's plugin (package renamed); that app was deleted in T-588, tag `archive/apps-pos-final`.
- Emulator/TEST build: `npm run sync:emulator -w @shareat/pos-shell`, then `./gradlew assembleEmulator` in `android/`. Points at `http://10.0.2.2:9008/pos`. A release build refuses a config with that URL.
- CI: `.github/workflows/pos-shell-build.yml` builds the APK. Nobody builds it on a droplet.

## Two APKs from one source (T-661)

The same shell builds a second app for the ERP v2 site: `net.shareat.erp2`, "SharEat ERP", opens `https://erp2.shareat.net` (the POS app stays `net.shareat.erppos`, `/pos`). The two install side by side.

- Pick at sync time: `SHELL_TARGET=pos` (default) or `SHELL_TARGET=erp` before `npx cap sync android`. Any other value throws.
- Pass the matching Gradle properties: `-PappId=net.shareat.erp2 "-PappName=SharEat ERP"` (defaults are the POS values). The Java package stays `net.shareat.erppos`.
- CI builds both as a matrix and uploads `pos-shell-<run>.apk` and `erp-shell-<run>.apk`.
- Emulator for erp: `SHELL_TARGET=erp POS_SHELL_MODE=emulator npx cap sync android` (opens `http://10.0.2.2:9008/`); the emulator build adds " TEST" to the name.

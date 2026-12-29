# POS v2 APK icon (Option 2: Red + V2)

## Goal
Replace the `apps/pos-shell` launcher icon (which was identical to POS v1's white + orange rocket icon) with Option 2: solid crimson red (`#DC2626`) background, white medallion with the real SharEat logo (`apps/erp/public/brand/logo-icon-512.png`), and a dark charcoal `V2` badge.

## Files touched
- `apps/pos-shell/android/app/src/main/res/values/ic_launcher_background.xml` (`#FFFFFF` → `#DC2626`)
- `apps/pos-shell/android/app/src/main/res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png`
- `apps/pos-shell/android/app/src/main/res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher_round.png`
- `apps/pos-shell/android/app/src/main/res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher_foreground.png`

## Note
`apps/pos-shell` is currently the shared source for both `SharEat POS` (`net.shareat.erppos`) and `SharEat ERP` (`net.shareat.erp2`) in `.github/workflows/pos-shell-build.yml`. Separate per-target icons can be added later with Gradle product flavors or resource overlays if desired.

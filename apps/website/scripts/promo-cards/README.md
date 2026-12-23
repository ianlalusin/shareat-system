# Promo card generator

Renders the Barkada / Squad bundle graphics used on `/promos` and the homepage teaser, in the
site's own design language (cream canvas, Baloo 2, red/gold) over a real Lipa photo.

    cd scripts/promo-cards
    node render.mjs            # writes <name>.webp, <name>-800w.webp, <name>-480w.webp here
    copy *.webp ..\..\public\promos\

Edit prices / facts in `render.mjs` (CARDS) — keep them equal to the POS bundle prices the
page reads from `src/data/.generated/store-packages.json`. Photos: `barkada.jpg`, `squad.jpg`
(crops of DSCF8715 / DSCF8713 from the June 2026 Lipa shoot). Needs Playwright's Chromium
(`npx playwright install chromium`) and `sharp` (already a dependency).

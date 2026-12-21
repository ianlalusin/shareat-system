# T-765: pair a clock tablet by scanning the QR shown on the ERP

**Status (21 Dec 2026):** superseded by T-766 (QR linking with approval). **Earlier:** spec, 20 Dec 2026. **Asked by:** Ian, 20 Dec ("tablet must scan qr shown on erp (erp are more likely to be used in laptop) then it will pair"). **Branch:** `feat/t765-clock-pairing-qr-scan`. **Scope:** clock terminals only. POS tablets pair another way (no code is copied) and are not touched.

## What exists
- ERP, Attendance, Terminals: after "Set up" or "Re-pair", `TokenReveal.tsx` shows the pairing token as text AND as a QR code. The card shows it once, but the token itself is NOT single-use: it is a sign-in token that works for 1 hour for anyone who holds it, and a re-pair does not cancel the old one.
- Tablet, `/clock`: the "Pair this terminal" screen has only a paste box. Nothing scans the QR. That is the gap.
- The QR is too small to scan from a laptop: a token is about 900 to 1100 characters, which makes about 113 to 125 squares a side at correction level M, drawn in 192 px. That is under 2 px a square, and the code has no white margin.

## What changes
1. **ERP side (`apps/erp/src/app/attendance/terminals/TokenReveal.tsx`)**: the QR becomes scannable from a laptop screen.
   - Correction level `L` (fewer squares; a screen has no smudges to recover from).
   - A white quiet zone of 4 squares on every side.
   - Size: as large as fits, target `min(480px, 100%)` wide, square, `image-rendering: pixelated` / `shape-rendering="crispEdges"`. The QR goes first, the text token moves under a "Show token" disclosure (kept for tablets with no camera).
   - Words on the card: "Open the clock page on the tablet, press Scan code, and point it at this square."
2. **Tablet side (`apps/erp/src/app/clock/page.tsx` + one new component `PairScanner.tsx` beside it)**:
   - Primary button **Scan code** (one primary on the screen). It opens the camera in the page, reads the QR, and calls the SAME pairing function the paste form calls. No second pairing path.
   - Scanner = the pattern already in `apps/customer/src/components/scan-sheet.tsx` (`BarcodeDetector` with `formats: ['qr_code']`, `getUserMedia`), camera handling as in `FaceClock.tsx` (stop every track on success, on close and on unmount).
   - Camera: back camera first (`facingMode: 'environment'`). A **Flip camera** button switches to the front one, for a tablet fixed to a stand.
   - **Cancel** closes the camera. While pairing runs after a read, show "Pairing..." and stop scanning (one read, one attempt).
   - A read that is not a pairing token (too short, or not three dot-separated parts) is ignored and scanning goes on; nothing is sent anywhere.
   - No `BarcodeDetector`, no camera, or camera refused: hide or disable Scan code with one plain line ("This tablet cannot scan here. Type the token instead.") and show the paste form. The paste form stays, under "Type it instead".
   - Errors use the existing pairing error sentences, unchanged.
3. **Rules that must hold (from T-203)**: the token never goes into a URL, a log, storage, a cookie or analytics; it lives only in memory for the one pairing call. The scan is in-page only: there is no "open a link from the camera app" version.

## Review conditions (AUDIT, 20 Dec, binding)
- **C1, less time on screen (`TokenReveal`).** A bigger QR can be read from across a room or from a phone photo, and the token works for an hour. So: (a) the QR and the text token hide themselves 5 minutes after the card appears (a code constant, a security limit like the PIN lockout, not a business setting); the card then says "Code expired. Press Re-pair for a new one."; (b) the card stays one-shot: Done or closing drops the token from state and it is never shown again. Test with fake timers: after 5 minutes neither the SVG nor the text token is in the DOM.
- **Nit, shape check (`PairScanner`).** Also reject a read longer than 4096 characters or holding anything outside base64url characters and dots. The source guard also bans `history.`, `document.cookie` and `navigator.clipboard`.
- Later, not this task: true single-use pairing on the server (only if the 1 hour window ever matters).

## Not in this task
- A short typed code exchanged for the token (a new sign-in surface; needs an AUDIT ruling). Only if the real-tablet scan fails.
- POS tablet pairing.

## Tests
- Unit, `TokenReveal`: level L is used; the SVG viewBox includes the 4-square margin; the text token is not in the DOM until "Show token" is pressed.
- Unit, the token-shape check: accepts a three-part token, ignores a URL, a short string, an empty read.
- Component, `PairScanner` with a mocked `BarcodeDetector` and `getUserMedia`: a valid read calls the pair callback once and stops all tracks; an invalid read does not call it; Cancel stops all tracks; no detector shows the fallback line and the paste form; Flip asks for the other camera.
- Source guard: no `localStorage`, `sessionStorage`, `console.` or `location` use in `PairScanner.tsx`.
- Existing: button-label ratchet (1 to 2 words), no-arrows guard, touch-target census (44 px), `/clock` tests.

## Done
- All of the above green; `tsc -p apps/erp` 0.
- ⚠ Tests cannot prove a camera reads a screen. **Done for real = one tablet paired by scanning a laptop**, by Ian. Until then the task is "built, tablet test owed".

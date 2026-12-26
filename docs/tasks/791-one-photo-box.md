# T-791 - One photo box in the whole app

**Status:** spec, 26 Dec 2026 (BOSS). Follows T-779 S3 and S4. No migration, no domain change.
**Ian, 26 Dec:** "for the entire app all that requires photo share this photo placeholder that has an upload icon inside; this replaces the need for an upload button for picture/images only. So delete all upload buttons for all image uploads and replace with this placeholder functionality."

## Now
All ten picture uploads already use `PhotoUpload`; `PhotoUpload.tsx` and `CsvFileInput.tsx` hold the only file inputs. What differs is the size, the words under the box, the Replace / Remove buttons beside it, and three pages where a button opens a window whose only job is one photo. The customer app and the website upload no pictures.

## Build
1. **One look.** `PhotoUpload` always draws the 64 px tile of T-779 S3: empty = upload icon and "Add photo" ("Photo or PDF" where a PDF is allowed: it must fit inside the tile) and nothing printed elsewhere. The 96 px stacked layout goes. `beside` stays for the checklist. The staff photo stays a circle.
2. **No upload buttons.** The empty tile is the button. A filled tile opens the full-size view, and that view gets Replace and Remove next to Close (Replace opens the picker; both close the view first). The small Replace and Remove buttons beside the tile go. Retry, Choose another and Cancel stay beside the tile, only while uploading or after a failure: they are not upload buttons.
   `PhotoThumb` (read-only) never shows Replace or Remove. A guarded stored file keeps its lock tile, and opening it is still one audited view per open; Replace on it must not need a second view.
3. **A photo that is the whole form saves by itself.** An optional prop on `PhotoUpload` submits its form once the upload is done, and its Remove runs the page's remove action when the stored photo is the one shown:
   - `menu/items/[id]`: the tile stands where the small thumb is. "Add photo", "Change photo", their window, "Save photo" and "Remove photo" go.
   - `staff/[employmentId]`: the avatar circle itself is the tile. The camera badge, the window, "Save photo" and "Remove photo" go. Remove only for whoever may remove today; someone who may not change the photo sees `PhotoThumb`.
   - `attendance/leave` certificate: "Attach certificate" goes.
   A refused save shows the server's words beside the tile and puts the old photo back. A double tap saves once.
4. **A photo inside a larger form** (expense and supplier invoice, delivery, collection, dispatch, banner, deduction agreement) keeps the form's own Save. Only the tile changes. Keep each required rule and its message; the field's label stays; drop hints that only say "upload".
5. CSV and zip pickers keep their button.

6. **A picture opens inside the app, never in a new tab or outside it** (Ian, 26 Dec: "when opening a picture contain it on app on modal or page, dont open externally or on new tab"). The full-size view is that place. One breaks the rule today: the scan in `staff/[employmentId]/DeductionAgreementsSection.tsx:150` is a plain link with `target="_blank"`; it opens the same view instead, still one audited view per open. A scan may be a PDF: read its kind from the stored file, never assume a picture. "Open PDF" inside the view keeps its new tab: a phone browser cannot show a PDF inside a page.

## Tests first
jsdom: the empty tile opens the picker; a filled one opens the view; Replace and Remove work from the view; no Replace or Remove beside the tile; Retry and Cancel in their states; a guarded file is viewed once per open; the three self-saving places submit once, and a refusal restores the old photo; `PhotoThumb` has neither button. A guard: no page under `apps/erp/src/app` has a control whose words are Upload, Add, Change, Choose, Attach, Save, Replace or Remove + photo, picture, image or certificate. A second guard: only `components/upload/Lightbox.tsx` may link to `/files/` or use `window.open`. Keep the T-441 guards green. Update the tests that pinned the old look, and say which.
Then the pages' own tests, touch target, spacing ratchets, form-grid and caller censuses, page ledger, README tests, tsc.

## Left out
The camera steps of the clock (they take the picture themselves); cropping; several photos in one field.

## Done 26 Dec 2026
Built as written. The three self-saving actions now return a refusal (success still redirects).
Tests: `t791-one-photo-box-dom` and `-guards` (written after the code). Old-look pins updated: `t779-checklist-compact-dom` (Replace and Remove are in the view; the two 96 px snapshots removed), `t771-p4-staff-detail-gates` (the tile name replaces "Change photo"), `t384-s3` (three button words dropped from the allowlist). The control census total rose by one passing control (`touch-target-baseline.json`; FAIL and UNRESOLVED unchanged).

**Done 26 Dec 2026:** #709, live. A refused save and the leave certificate were tested in jsdom only; a real phone camera is on the on-site list.

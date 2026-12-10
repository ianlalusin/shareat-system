import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-659 S3 - guards that read source (no database): the photo is opened only by its own audited rule, a reject changes pay only through the existing path, retention rides the armed
 * nightly job, the review screens show words and never numbers, the switch is a confirmed policy version. Each test names the mutant that turns it red.
 */
const ROOT = join(__dirname, '..', '..');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('the punch photo is opened only by its own audited rule', () => {
  const files = read('packages', 'domain', 'src', 'files', 'index.ts');
  const review = read('packages', 'domain', 'src', 'attendance', 'face-review.ts');

  it('readFileUrl routes a punch_photo through decidePunchPhotoRead BEFORE the shared capability rule, auditing the view and the refusal', () => {
    // mutant: the punch_photo branch is dropped, so the shared assertCanRead (an UPLOAD capability) decides
    const branch = files.indexOf("file.purpose === 'punch_photo'");
    const shared = files.indexOf('await assertCanRead(trx, actor, file);');
    expect(branch).toBeGreaterThan(0);
    expect(branch).toBeLessThan(shared);
    const block = files.slice(branch, shared);
    expect(block).toMatch(/decidePunchPhotoRead\(trx, actor, file\)/);
    expect(block).toMatch(/recordPunchPhotoViewRefused\(actor, verdict\)/);
    expect(block).toMatch(/recordPunchPhotoViewed\(trx, actor, verdict\)/);
    expect(block).toMatch(/throw new FileNotFoundError/);
    expect(block).toMatch(/Math\.min\(input\.expiresInSeconds \?\? PUNCH_PHOTO_LINK_SECONDS, PUNCH_PHOTO_LINK_SECONDS\)/);
  });

  it('the rule needs manage_attendance at the punch\'s own store and refuses the person in the photo', () => {
    // mutant: the own-photo refusal or the store-scoped capability is removed
    expect(review).toMatch(/if \(by\.personId === row\.personId\) return verdict\(false\)/);
    expect(review).toMatch(/can\(tx, by, 'manage_attendance', \{ storeId: row\.storeId \}\)/);
  });

  it('the audit rows carry the punch-face id and never a file id, a path or a URL', () => {
    const viewed = review.slice(review.indexOf('export async function recordPunchPhotoViewed'), review.indexOf('/** A refused attempt'));
    expect(viewed).toMatch(/after: \{ punchFaceId: verdict\.punchFaceId \}/);
    expect(stripComments(viewed)).not.toMatch(/storagePath|fileId|signedUrl|url/i);
  });
});

describe('a reject changes pay only through the existing path', () => {
  const punches = read('packages', 'db', 'src', 'repo', 'attendance-punches.ts');
  const review = read('packages', 'domain', 'src', 'attendance', 'face-review.ts');
  const decide = review.slice(review.indexOf('async function decide('), review.indexOf('// Retention'));

  it('listForDay leaves a rejected face punch out, exactly as it leaves out a superseded one', () => {
    // mutant: the not-exists on review_outcome = 'rejected' is removed
    const listForDay = punches.slice(punches.indexOf('export async function listForDay'), punches.indexOf('export async function listForStoreRange'));
    expect(listForDay).toMatch(/c\.supersedes_punch_id/);
    expect(listForDay).toMatch(/f\.review_outcome = 'rejected'/);
  });

  it('decide: refuse a stranger, then the reviewer\'s own punch, then a frozen day, THEN write, audit and recompute', () => {
    // mutant: the frozen-day or own-punch check moves after the write
    const order = ['authorize(tx, actor', 'row.personId === actor.personId', 'day?.frozenAt', 'markReviewed(tx', 'auditLogRepo.append', 'adjudicateDay(tx'];
    const at = order.map((o) => decide.indexOf(o));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('a reject needs a reason and the review writes no money: no ledger, pay run or adjustment import', () => {
    expect(review).toMatch(/Say why this clock-in is rejected/);
    expect(stripComments(review)).not.toMatch(/postEntry|payRun|recordAdjustment|ledger/i);
  });
});

describe('retention rides the armed nightly job', () => {
  const scheduler = read('packages', 'domain', 'src', 'scheduler', 'index.ts');
  const review = read('packages', 'domain', 'src', 'attendance', 'face-review.ts');

  it('the nightly orphan-file sweep also runs purgeFacePhotos for the org, and a failed purge is reported, never swallowed', () => {
    // mutant: the purge call is removed from the nightly job, so photos live for ever
    const body = scheduler.slice(scheduler.indexOf("runJobForOrg(org, 'orphan_file_sweep'"), scheduler.indexOf('T-276 / DEF-305'));
    expect(body).toMatch(/purgeFacePhotos\(org\.id\)/);
    expect(body).toMatch(/\.\.\.purge\.failed/);
  });

  it('the cut is strictly after purge_after (kept through day 90 of a 90-day rule) and the retention days come from the rule, not a literal', () => {
    const repo = read('packages', 'db', 'src', 'repo', 'attendance-face.ts');
    expect(repo).toMatch(/f\.purge_after < \$\{input\.today\}::date/);
    expect(stripComments(review)).not.toMatch(/(?<![\w.])90(?![\w.])/);
  });

  it('S4 (M5): the storage OBJECT is removed FIRST; a row whose object could not be removed is kept (the pending delete) and reported', () => {
    // mutant: the old order (rows first, objects after the commit) -> a failed removal strands a biometric with no row left to say it is due
    const purge = review.slice(review.indexOf('export async function purgeFacePhotos'), review.indexOf('// The clock-mode switch'));
    expect(purge.indexOf('storage.remove(r.storagePath)')).toBeGreaterThan(0);
    expect(purge.indexOf('storage.remove(r.storagePath)')).toBeLessThan(purge.indexOf('deletePunchFace(tx'));
    expect(purge).toMatch(/stuck\.add\(r\.id\)/);
    expect(purge).toMatch(/result\.failed\.push/);
  });
});

describe('the screens show words, never numbers', () => {
  const section = read('apps', 'erp', 'src', 'app', 'attendance', 'FaceReviewSection.tsx');
  const actions = read('apps', 'erp', 'src', 'app', 'attendance', 'face-review-actions.ts');
  const settings = read('apps', 'erp', 'src', 'app', 'settings', 'face-clock', 'page.tsx');

  it('the review list never names a score, a similarity or an embedding in what it renders', () => {
    // mutant: a score column is added to the review row
    for (const src of [section, actions]) expect(stripComments(src)).not.toMatch(/score|similarity|embedding/i);
  });

  it('the reject form offers a FIXED list of reasons (a word, not typed text about a face) and no free-text box', () => {
    expect(section).toMatch(/Object\.entries\(REJECT_REASONS\)/);
    expect(stripComments(section)).not.toMatch(/<Input|<Textarea|type="text"/);
    expect(actions).toMatch(/REJECT_REASONS as Record<string, string>\)\[str\(formData, 'reason'\)\] \?\? ''/);
  });

  it('the photo is shown only through the shared guarded thumbnail (a lock tile; one audited view per open through /files/[fileId]), never an <img> or a stored URL', () => {
    // mutant: an <img src="/files/..."> or a signed URL is put straight into the page
    expect(section).toMatch(/<PhotoThumb purpose="punch_photo"/);
    expect(stripComments(section)).not.toMatch(/<img|signedUrl|getDownloadURL|https?:\/\//);
    expect(read('apps', 'erp', 'src', 'components', 'upload', 'upload-rules.ts')).toMatch(/GUARDED_PURPOSES[^\n]*'punch_photo'/);
  });

  it('the settings page switches mode only through a confirmed form (tier confirm, both directions), never a bare button, and shows counts only', () => {
    // mutant: the ConfirmDestructive wrapper is removed from a switch
    expect(settings.match(/tier="confirm"/g)).toHaveLength(2);
    expect(settings).toMatch(/label="Switch to the scanner"/);
    expect(settings).toMatch(/label="Switch to the camera"/);
    expect(stripComments(settings)).not.toMatch(/personName|displayName|embedding|score|photo/i);
  });
});

describe('the clock-mode switch is a policy version, audited', () => {
  const review = read('packages', 'domain', 'src', 'attendance', 'face-review.ts');
  const sw = review.slice(review.indexOf('export async function setClockMode'), review.indexOf('// The trial report'));
  it('goes through supersedeConfig (history kept, never an in-place edit) and audits attendance.clock_mode_changed', () => {
    // mutant: the audit row is dropped / an UPDATE replaces the supersede
    expect(sw).toMatch(/supersedeConfig\(tx, actor/);
    expect(sw).toMatch(/action: 'attendance\.clock_mode_changed'/);
    expect(stripComments(sw)).not.toMatch(/\.update\(|update store_attendance_config/);
    expect(sw.indexOf('authorize(tx, actor')).toBeLessThan(sw.indexOf('getLiveConfig'));
  });
});

describe('registered everywhere a page must be', () => {
  it('has a route-capability row, a settings index row, a crumb, a pages-ledger row and an Ask ERP paragraph', () => {
    expect(read('apps', 'erp', 'src', 'lib', 'route-capability.ts')).toMatch(/'\/settings\/face-clock': 'manage_store_settings'/);
    expect(read('apps', 'erp', 'src', 'app', 'settings', 'page.tsx')).toMatch(/href="\/settings\/face-clock"/);
    expect(read('apps', 'erp', 'src', 'components', 'nav-crumbs.ts')).toMatch(/'\/settings\/face-clock'/);
    expect(read('docs', 'ui-review', 'PAGES.md')).toMatch(/\| \/settings\/face-clock \|/);
    expect(read('docs', 'ask-erp-manual.md')).toMatch(/## Clocking in with the camera/);
    expect(read('packages', 'domain', 'src', 'ask-erp', 'knowledge.generated.json')).toMatch(/Clocking in with the camera/);
  });
});

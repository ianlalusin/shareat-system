/**
 * T-678 fix pass - static guards for the three screen findings (the money ones are integration tests in packages/domain).
 *  M4  the payroll amount boxes live INSIDE the Post form, so what is typed is what posts.
 *  L8  `/salary-advances/mine` is open to any signed-in staff and reads only the signed-in person.
 *  UI  the store-limits button carries words, not a bare icon.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { capabilitiesForRoute } from '../src/lib/route-capability';

const src = (rel: string) => readFileSync(join(__dirname, '..', 'src', rel), 'utf8');

describe('T-678 fix M4 - the payroll amount boxes are part of what Post submits', () => {
  const page = src('app/payroll/page.tsx');
  const postForm = page.slice(page.indexOf('<form action={postPayRunAction}'));
  const formEnd = postForm.indexOf('</form>');
  it('the Post form (action={postPayRunAction}) contains the boxes and the Post button', () => {
    const body = postForm.slice(0, formEnd);
    expect(body).toContain('{boxes}');
    expect(body).toContain('Post {pv.slips.length}');
  });
  it('the boxes block names its inputs adv_<personId>, and no box is a hidden copy of an earlier preview any more', () => {
    expect(page).toContain('name={`adv_${b.personId}`}');
    expect(page).not.toMatch(/type="hidden" name=\{`adv_/);
  });
  it('Update preview is the same form sent as GET to /payroll', () => {
    expect(page).toMatch(/formMethod="get" formAction="\/payroll"/);
  });
});

describe('T-678 fix L8 - any staff member can open their OWN salary advances', () => {
  it('the route is open (no capability), while the main page keeps its three', () => {
    expect(capabilitiesForRoute('/salary-advances/mine')).toEqual([]);
    expect(capabilitiesForRoute('/salary-advances').length).toBeGreaterThan(0);
  });
  it('the page reads only the signed-in person', () => {
    const page = src('app/salary-advances/mine/page.tsx');
    expect(page).toContain('personId: actor.personId');
    expect(page).not.toContain('searchParams');
  });
});

describe('T-678 fix UI - the store-limits button says what it does', () => {
  it('"Save limits", with its words kept (icon={null}), not an icon-only Save', () => {
    const page = src('app/salary-advances/page.tsx');
    expect(page).toMatch(/icon=\{null\}>\s*Save limits\s*<\/SubmitButton>/);
  });
});

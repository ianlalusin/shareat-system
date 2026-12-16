/** T-734 S2 - the Loyalty screens are gated by their capabilities, every write goes through the domain (which checks again), and no secret reaches an address, a flash or a log. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { capabilitiesForRoute } from '../src/lib/route-capability';

const read = (p: string) => readFileSync(resolve(__dirname, '..', 'src', p), 'utf8');

describe('T-734 S2 /loyalty', () => {
  it('the rewards page needs manage_loyalty; the members pages need view_loyalty_members [kills: a manager reaching rewards or phones]', () => {
    expect(capabilitiesForRoute('/loyalty')).toEqual(['manage_loyalty']);
    expect(capabilitiesForRoute('/loyalty/members')).toEqual(['view_loyalty_members']);
    expect(capabilitiesForRoute('/loyalty/members/abc')).toEqual(['view_loyalty_members']);
  });

  it('every action calls a domain function; none writes SQL itself [kills: a write that skips the capability check]', () => {
    const a = read('app/loyalty/actions.ts');
    for (const fn of ['saveLoyaltyReward', 'setLoyaltyStoreSwitch']) expect(a).toContain(fn);
    const m = read('app/loyalty/members/actions.ts');
    for (const fn of ['adjustPoints', 'resetMemberPassword', 'deleteLoyaltyMember']) expect(m).toContain(fn);
    for (const src of [a, m]) expect(src).not.toMatch(/\bsql`|\.execute\(/);
  });

  it('the domain authorizes each staff function first [kills: an unguarded function]', () => {
    const admin = read('../../../packages/domain/src/loyalty/admin.ts');
    expect(admin.match(/authorize\(tx, actor, 'manage_loyalty'/g)?.length).toBe(3);
    const members = read('../../../packages/domain/src/loyalty/members.ts');
    expect(members.match(/authorize\(tx, actor, 'view_loyalty_members'/g)?.length).toBe(2); // the list and the member page
    expect(members.match(/authorize\(tx, actor, 'manage_loyalty'/g)?.length).toBe(2); // reset a password and delete: not the viewing right
    expect(members.match(/authorize\(tx, actor, 'adjust_loyalty_points'/g)?.length).toBe(1);
  });

  it('the member search is a POST (a server action), never a ?q= in the address, and Reset and Delete show only with manage_loyalty [kills: a phone number in the URL and the log; buttons a person cannot use]', () => {
    const page = read('app/loyalty/members/page.tsx');
    expect(page).not.toMatch(/q\?: string|sp\.q|method="get"/);
    const search = read('app/loyalty/members/MemberSearch.tsx');
    expect(search).toContain('searchMembersAction');
    expect(search).not.toMatch(/method="get"|location|searchParams|router\.(push|replace)/);
    const detail = read('app/loyalty/members/[memberId]/page.tsx');
    expect(detail).toContain("can(tx, actor, 'manage_loyalty'");
    expect(detail).toMatch(/mayManage \? <ResetPassword/);
  });

  it('the temporary password goes back to the screen that asked and never into the address or the flash [kills: a password in a URL]', () => {
    const m = read('app/loyalty/members/actions.ts');
    const reset = m.slice(m.indexOf('export async function resetPasswordAction'), m.indexOf('export async function deleteMemberAction'));
    expect(reset).toContain('temporaryPassword');
    expect(reset).not.toContain('redirectWithFlash');
  });

  it('the member page never asks the domain for a code text, and only shows Adjust points to someone who holds the capability [kills: a visible code; a button for the wrong person]', () => {
    const p = read('app/loyalty/members/[memberId]/page.tsx');
    expect(p).toContain("can(tx, actor, 'adjust_loyalty_points'");
    expect(p).toContain('mayAdjust ?');
    expect(p).not.toMatch(/\.code\b/);
  });

  it('the screens carry no arrow on a button and no carriage return [kills: house style drift]', () => {
    for (const f of ['app/loyalty/page.tsx', 'app/loyalty/RewardForm.tsx', 'app/loyalty/actions.ts', 'app/loyalty/members/page.tsx', 'app/loyalty/members/AdjustForm.tsx', 'app/loyalty/members/ResetPassword.tsx', 'app/loyalty/members/actions.ts', 'app/loyalty/members/[memberId]/page.tsx']) {
      const src = read(f);
      expect(src, f).not.toMatch(/\r/);
      expect(src, f).not.toMatch(/[→←↗↘]/);
    }
  });
});

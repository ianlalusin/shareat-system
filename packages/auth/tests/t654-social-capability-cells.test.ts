import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// One module (capabilities.ts imports nothing), same posture as t641-ask-erp-capability-cell.test.ts.
import { CAPABILITIES, CAPABILITY_AREA, CAPABILITY_LABEL, CAPABILITY_MATRIX, CAPABILITY_SCOPE, ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER, ROLE_ONLY_CAPABILITIES, SUPER_ADMIN_ONLY_CAPABILITIES } from '../src/capabilities';

/**
 * T-654 S1 (Ian, 28 Nov 2026): the Messenger inbox's two words, pinned by hand (the matrix test only proves code = document, so a wrong cell written into BOTH would pass it).
 *  - `manage_social_channels`: org scope, admin area, super admin and admin yes, manager and staff NO. Connecting a page hands the system a page token and an app secret.
 *  - `reply_social_messages`: STORE scope, customers area, super admin, admin and manager yes; STAFF NO by default and grantable ("staff the store grants").
 * The refusals against the real features (a store-scoped replier is refused another store's conversation; a person without the word is refused before anything is read) are in
 * packages/domain/tests/integration/t654-s1-social-inbox.test.ts.
 */
const MATRIX_DOC = readFileSync(resolve(__dirname, '../../../docs/decisions/CAPABILITY-MATRIX.md'), 'utf8');
const docRow = (name: string) => MATRIX_DOC.split('\n').find((l) => l.startsWith(`| \`${name}\` |`));

describe('manage_social_channels cell, pinned by hand', () => {
  const NAME = 'manage_social_channels';
  it('is registered once', () => {
    expect(CAPABILITIES.filter((c) => c === NAME)).toHaveLength(1);
  });
  it('super admin and admin yes; manager and staff no [kills: a manager who can hand the system a page token]', () => {
    expect(CAPABILITY_MATRIX.manage_social_channels).toEqual({ super_admin: true, admin: true, manager: false, staff: false });
  });
  it('org scope, area admin, with a label [kills: store scope; a missing label]', () => {
    expect(CAPABILITY_SCOPE.manage_social_channels).toBe('org');
    expect(CAPABILITY_AREA.manage_social_channels).toBe('admin');
    expect(CAPABILITY_LABEL.manage_social_channels.length).toBeGreaterThan(10);
  });
  it('is grantable (not role-only, not super-admin-only) and joins the elevated set of an admin-less org by derivation', () => {
    expect(ROLE_ONLY_CAPABILITIES.has(NAME)).toBe(false);
    expect(SUPER_ADMIN_ONLY_CAPABILITIES).not.toContain(NAME);
    expect(ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER).toContain(NAME);
  });
  it('has a row in CAPABILITY-MATRIX.md: org, yes, yes, no, no [kills: code and document drifting]', () => {
    expect(docRow(NAME), 'no manage_social_channels row in CAPABILITY-MATRIX.md').toBeDefined();
    expect(docRow(NAME)).toMatch(/^\| `manage_social_channels` \| org \| ✅ \| ✅ \| ✗ \| ✗ \|/);
  });
});

describe('reply_social_messages cell, pinned by hand', () => {
  const NAME = 'reply_social_messages';
  it('is registered once', () => {
    expect(CAPABILITIES.filter((c) => c === NAME)).toHaveLength(1);
  });
  it('super admin, admin and manager yes; staff no by default [kills: staff allowed by default; a manager locked out]', () => {
    expect(CAPABILITY_MATRIX.reply_social_messages).toEqual({ super_admin: true, admin: true, manager: true, staff: false });
  });
  it('STORE scope, area customers, with a label [kills: org scope (a manager of one store would read every store); a missing label]', () => {
    expect(CAPABILITY_SCOPE.reply_social_messages).toBe('store');
    expect(CAPABILITY_AREA.reply_social_messages).toBe('customers');
    expect(CAPABILITY_LABEL.reply_social_messages.length).toBeGreaterThan(10);
  });
  it('is grantable, and a manager already holds it so it is not in the elevated set', () => {
    expect(ROLE_ONLY_CAPABILITIES.has(NAME)).toBe(false);
    expect(SUPER_ADMIN_ONLY_CAPABILITIES).not.toContain(NAME);
    expect(ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER).not.toContain(NAME);
  });
  it('has a row in CAPABILITY-MATRIX.md: store, yes, yes, yes, no [kills: code and document drifting]', () => {
    expect(docRow(NAME), 'no reply_social_messages row in CAPABILITY-MATRIX.md').toBeDefined();
    expect(docRow(NAME)).toMatch(/^\| `reply_social_messages` \| store \| ✅ \| ✅ \| ✅ \| ✗ \|/);
  });
});

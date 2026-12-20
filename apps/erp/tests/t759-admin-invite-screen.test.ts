/**
 * T-759 — the Invite / New link controls on `/admin/users/[personId]`, and the two actions' return shape.
 * Harness: the same mocked-session, mocked-`userDetail` render as `t343-s6b-admin-users-labels.test.ts`. No database, no Firebase.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '../../../packages/auth/src/capabilities';

const redirectMock = vi.fn((to: string) => {
  throw new Error(`redirect:${to}`);
});
vi.mock('next/navigation', () => ({
  redirect: (to: string) => redirectMock(to),
  notFound: () => {
    throw new Error('notFound() called unexpectedly');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const ACTOR = { orgId: 'org-1', personId: 'actor-admin-1' };
vi.mock('../src/lib/session', () => ({ requireActor: vi.fn(async () => ACTOR), clearSessionCookie: vi.fn(async () => {}) }));
const requirePageAccessMock = vi.fn();
vi.mock('../src/lib/page-access', () => ({ requirePageAccess: (...a: unknown[]) => requirePageAccessMock(...a) }));
vi.mock('@/lib/constraint-messages', () => ({ errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ children }: { children: unknown }) => children,
}));
const flashMock = vi.fn();
vi.mock('@/lib/flash', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  redirectWithFlash: (...a: unknown[]) => flashMock(...a),
}));
vi.mock('@shareat/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shareat/db')>();
  return {
    ...actual,
    pinAttemptsRepo: { ...actual.pinAttemptsRepo, statusForActor: vi.fn(async () => ({ capped: false, cappedAt: null })) },
  };
});
vi.mock('../src/app/admin/users/[personId]/permissions', () => ({ PermissionsSection: () => null }));

const inviteMock = vi.fn();
const newLinkMock = vi.fn();
vi.mock('@shareat/auth', async (orig) => ({
  ...(await orig<typeof import('@shareat/auth')>()),
  inviteEmailLogin: (...a: unknown[]) => inviteMock(...a),
  newPasswordLink: (...a: unknown[]) => newLinkMock(...a),
  can: vi.fn(async () => true),
}));
vi.mock('@shareat/sync-firestore', () => ({ createLoginInviteDriver: () => ({ standIn: true }) }));

const userDetailMock = vi.fn();
vi.mock('../src/app/admin/users/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/app/admin/users/lib')>();
  return {
    ...actual,
    userDetail: (...a: unknown[]) => userDetailMock(...a),
    withOrgPrincipal: async (_orgId: string, fn: (tx: unknown) => unknown) => fn({}),
  };
});

const PERSON_ID = 'person-1';

function detail(role: Role | null, withEmailLogin: boolean) {
  return {
    person: {
      id: PERSON_ID,
      orgId: 'org-1',
      displayName: 'Jamie Cruz',
      isActive: true,
      kind: 'employee' as const,
      role,
      grantedAt: new Date('2026-01-01T00:00:00Z'),
      storeScopeCount: 0,
      activeGrantCount: 0,
    },
    pinResetPending: false,
    stores: [] as never[],
    grants: [] as never[],
    credentials: withEmailLogin
      ? [{ id: 'cred-1', kind: 'firebase' as const, storeId: null, externalId: 'uid-abc', createdAt: new Date('2026-12-01T00:00:00Z') }]
      : ([] as never[]),
    openJobs: [] as never[],
  };
}

let Page: typeof import('../src/app/admin/users/[personId]/page').default;
let actions: typeof import('../src/app/admin/users/actions');
beforeAll(async () => {
  Page = (await import('../src/app/admin/users/[personId]/page')).default;
  actions = await import('../src/app/admin/users/actions');
}, 30_000);
beforeEach(() => {
  redirectMock.mockClear();
  flashMock.mockClear();
  inviteMock.mockReset();
  newLinkMock.mockReset();
});

async function render(d: ReturnType<typeof detail>, actor = ACTOR, personId = PERSON_ID): Promise<string> {
  userDetailMock.mockResolvedValueOnce(d);
  requirePageAccessMock.mockResolvedValueOnce({ actor, refusal: null });
  return renderToStaticMarkup(await Page({ params: Promise.resolve({ personId }), searchParams: Promise.resolve({}) }));
}

describe('T-759 screen — Invite shows only when ruling 7 says so', () => {
  it('a manager with no email login: Email field, Invite, and the by-hand form under "Link by hand"', async () => {
    const html = await render(detail('manager', false));
    expect(html).toContain('name="email"');
    expect(html).toContain('>Invite<');
    expect(html).toContain('Link by hand');
    expect(html).not.toContain('New link');
  });

  it('a staff-role person: no Invite (they sign in with a PIN)', async () => {
    const html = await render(detail('staff', false));
    expect(html).not.toContain('name="email"');
    expect(html).not.toContain('>Invite<');
  });

  it('a person with no role: no Invite', async () => {
    const html = await render(detail(null, false));
    expect(html).not.toContain('>Invite<');
  });

  it('a manager who already has an email login: no Invite form, a New link button on the row', async () => {
    const html = await render(detail('manager', true));
    expect(html).not.toContain('name="email"');
    expect(html).toContain('New link');
  });

  it('your own screen: neither Invite nor New link', async () => {
    const html = await render(detail('admin', true), { orgId: 'org-1', personId: PERSON_ID });
    expect(html).not.toContain('New link');
    const html2 = await render(detail('admin', false), { orgId: 'org-1', personId: PERSON_ID });
    expect(html2).not.toContain('>Invite<');
  });
});

describe('T-759 actions — the link is returned to the form and goes nowhere else', () => {
  const fd = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };

  it('invite: returns the link; no redirect and no flash (so it is in no URL or cookie)', async () => {
    inviteMock.mockResolvedValueOnce({ credentialId: 'c1', link: 'https://stand-in.invalid/reset?oobCode=SECRET' });
    const out = await actions.inviteLoginAction(fd({ personId: PERSON_ID, email: 'a@example.com' }));
    expect(out).toEqual({ kind: 'link', link: 'https://stand-in.invalid/reset?oobCode=SECRET' });
    expect(redirectMock).not.toHaveBeenCalled();
    expect(flashMock).not.toHaveBeenCalled();
    expect(inviteMock).toHaveBeenCalledWith(ACTOR, { standIn: true }, { personId: PERSON_ID, email: 'a@example.com' });
  });

  it('invite: a login made without a link says "press New link"', async () => {
    inviteMock.mockResolvedValueOnce({ credentialId: 'c1', link: null });
    const out = await actions.inviteLoginAction(fd({ personId: PERSON_ID, email: 'a@example.com' }));
    expect(out).toEqual({ kind: 'no-link', message: 'Login made. The link could not be made; press New link.' });
  });

  it('invite: a bad email is refused by the field rule before the domain is called', async () => {
    const out = await actions.inviteLoginAction(fd({ personId: PERSON_ID, email: 'not-an-email' }));
    expect(out?.kind).toBe('error');
    expect(inviteMock).not.toHaveBeenCalled();
  });

  it('invite: a domain refusal comes back as a sentence, not a redirect', async () => {
    inviteMock.mockRejectedValueOnce(new Error('That email belongs to somebody else.'));
    const out = await actions.inviteLoginAction(fd({ personId: PERSON_ID, email: 'a@example.com' }));
    expect(out).toEqual({ kind: 'error', message: 'That email belongs to somebody else.' });
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('new link: returns the link; refusal returns a sentence', async () => {
    newLinkMock.mockResolvedValueOnce({ link: 'https://stand-in.invalid/reset?oobCode=NEW' });
    expect(await actions.newLinkAction(fd({ personId: PERSON_ID }))).toEqual({ kind: 'link', link: 'https://stand-in.invalid/reset?oobCode=NEW' });
    newLinkMock.mockRejectedValueOnce(new Error('This person has already signed in. A new link cannot be made from here.'));
    expect(await actions.newLinkAction(fd({ personId: PERSON_ID }))).toMatchObject({ kind: 'error' });
    expect(redirectMock).not.toHaveBeenCalled();
    expect(flashMock).not.toHaveBeenCalled();
  });
});

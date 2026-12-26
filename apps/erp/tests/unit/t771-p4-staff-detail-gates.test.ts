import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Action gates p4 - `/staff/[employmentId]`: the photo and signature controls are not drawn when the viewer IS the person (domain people/staff-media.ts refuses
 * self-edit), and the PIN control for a manager-or-above target needs manage_users on top of enrol_staff. Data layer mocked, markup asserted.
 */
const H: { allowed: Set<string>; isSelf: boolean; role: string } = { allowed: new Set(), isSelf: false, role: 'staff' };
const ALL = [
  'issuePinAction', 'renamePersonAction', 'setGovernmentIdsAction', 'setPositionsAction', 'setStaffPhotoAction', 'removeStaffPhotoAction',
  'setStaffSignatureAction', 'removeStaffSignatureAction', 'endEmploymentAction', 'issueAdminPinAction',
].map((n) => `staff/actions.ts:${n}`);

vi.mock('next/navigation', () => ({
  usePathname: () => '/staff/emp-1',
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error('notFound'); },
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));
vi.mock('@/lib/flash', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), withFlash: vi.fn(async (p: Promise<unknown>) => p), redirectWithFlash: vi.fn() }));
vi.mock('../../src/lib/page-access', () => ({ requirePageAccess: vi.fn(async () => ({ actor: { orgId: 'org-1', personId: 'me-1' }, refusal: null })) }));
vi.mock('@/lib/action-access', () => ({
  actionsAllowed: vi.fn(async (_a: unknown, keys: string[]) => Object.fromEntries(keys.map((k) => [k, H.allowed.has(k)]))),
  canAct: vi.fn(async () => true),
}));
vi.mock('../../src/app/staff/actions', () => Object.fromEntries([
  'activateAccountAction', 'endEmploymentAction', 'issuePinAction', 'reopenEmployeeIdPinsAction', 'reinstateAccountAction', 'suspendAccountAction', 'removeStaffPhotoAction',
  'removeStaffSignatureAction', 'renamePersonAction', 'setGovernmentIdsAction', 'setPositionsAction', 'setStaffPhotoAction', 'setStaffSignatureAction',
].map((n) => [n, vi.fn()])));
vi.mock('../../src/app/staff/lib', () => ({
  employmentDetail: vi.fn(async () => ({
    employment: { id: 'emp-1', personId: H.isSelf ? 'me-1' : 'p-2', storeId: 'store-1', staffCode: 'S1', startedOn: '2026-01-01', endedOn: null, employmentStatus: 'regular' },
    personName: 'Ana Cruz', nameParts: { firstName: 'Ana', middleName: null, lastName: 'Cruz' }, storeName: 'Lipa', role: H.role, positions: [], accountStatus: 'active',
    canManageAccount: false, canRename: true, isSelf: H.isSelf,
  })),
  positionsForStore: vi.fn(async () => []),
  livePinFor: vi.fn(async () => null),
  otherOpenBranchesFor: vi.fn(async () => ({ branches: [], hiddenCount: 0 })),
  governmentIdsFor: vi.fn(async () => null),
  mediaFor: vi.fn(async () => ({ photoFileId: null, hasSignature: true, signatureFileId: null })),
  deductionAgreementsFor: vi.fn(async () => null),
  documentsFor: vi.fn(async () => null),
  accessOffAtStoreFor: vi.fn(async () => false),
  pinResetPendingFor: vi.fn(async () => false),
}));
vi.mock('../../src/app/staff/[employmentId]/DeductionAgreementsSection', () => ({ DeductionAgreementsSection: () => null }));
vi.mock('../../src/app/staff/[employmentId]/DocumentsSection', () => ({ DocumentsSection: () => null }));

async function render(): Promise<string> {
  const mod = await import('../../src/app/staff/[employmentId]/page');
  const element = await mod.default({ params: Promise.resolve({ employmentId: 'emp-1' }), searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(element as never);
}

beforeEach(() => {
  H.allowed = new Set(ALL);
  H.isSelf = false;
  H.role = 'staff';
});

describe('action gates p4 - /staff/[employmentId]', () => {
  it('another person: the photo, signature and PIN controls are drawn', async () => {
    const html = await render();
    expect(html).toContain('aria-label="Staff photo: Add photo"');
    expect(html).toContain('Remove signature');
    expect(html).toContain('name="pin"');
  });

  it('the viewer is the person: no photo control and no signature controls (the domain refuses self-edit)', async () => {
    H.isSelf = true;
    const html = await render();
    expect(html).not.toContain('Staff photo');
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain('Remove signature');
  });

  it('a manager target needs manage_users: without it the PIN control is absent', async () => {
    H.role = 'manager';
    H.allowed.delete('staff/actions.ts:issueAdminPinAction');
    expect(await render()).not.toContain('name="pin"');
  });
});

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The two doors to positions: the Users and roles screens, and `/staff/[employmentId]?edit=positions`. Data layer mocked, markup asserted. */
const H: { allowedAt: Set<string>; role: string; jobs: { id: string; storeId: string; positions: { name: string; isPrimary: boolean }[] }[] } = {
  allowedAt: new Set(),
  role: 'staff',
  jobs: [],
};
const SET = 'staff/actions.ts:setPositionsAction';

vi.mock('next/navigation', () => ({
  usePathname: () => '/x',
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error('notFound'); },
}));
vi.mock('@/lib/flash', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), withFlash: vi.fn(async (p: Promise<unknown>) => p), redirectWithFlash: vi.fn() }));
vi.mock('@/components/ui', async (importOriginal) => {
  const { createElement } = await import('react');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    FormModal: ({ title, defaultOpen }: { title: string; defaultOpen?: boolean }) => createElement('button', { 'data-window': title, 'data-open': String(Boolean(defaultOpen)) }, title),
  };
});
vi.mock('../../src/lib/page-access', () => ({ requirePageAccess: vi.fn(async () => ({ actor: { orgId: 'org-1', personId: 'me-1' }, refusal: null })) }));
vi.mock('@/lib/action-access', () => ({
  actionsAllowed: vi.fn(async (_a: unknown, keys: string[], storeId?: string) => Object.fromEntries(keys.map((k) => [k, H.allowedAt.has(storeId ?? '')]))),
  canAct: vi.fn(async () => true),
}));

vi.mock('../../src/app/staff/actions', () => Object.fromEntries([
  'activateAccountAction', 'endEmploymentAction', 'issuePinAction', 'reopenEmployeeIdPinsAction', 'reinstateAccountAction', 'suspendAccountAction', 'removeStaffPhotoAction',
  'removeStaffSignatureAction', 'renamePersonAction', 'setGovernmentIdsAction', 'setPositionsAction', 'setStaffPhotoAction', 'setStaffSignatureAction',
].map((n) => [n, vi.fn()])));
vi.mock('../../src/app/staff/lib', () => ({
  employmentDetail: vi.fn(async () => ({
    employment: { id: 'emp-1', personId: 'p-2', storeId: 'store-1', staffCode: 'S1', startedOn: '2026-01-01', endedOn: null, employmentStatus: 'regular' },
    personName: 'Sample Person', nameParts: { firstName: 'Sample', middleName: null, lastName: 'Person' }, storeName: 'North', role: H.role,
    positions: [{ positionId: 'b', name: 'Cook', isPrimary: false }, { positionId: 'a', name: 'Server', isPrimary: true }],
    accountStatus: 'active', canManageAccount: false, canRename: true, isSelf: false,
  })),
  positionsForStore: vi.fn(async () => []),
  livePinFor: vi.fn(async () => null),
  otherOpenBranchesFor: vi.fn(async () => ({ branches: [], hiddenCount: 0 })),
  governmentIdsFor: vi.fn(async () => null),
  mediaFor: vi.fn(async () => ({ photoFileId: null, hasSignature: false, signatureFileId: null })),
  deductionAgreementsFor: vi.fn(async () => null),
  documentsFor: vi.fn(async () => null),
  accessOffAtStoreFor: vi.fn(async () => false),
  pinResetPendingFor: vi.fn(async () => false),
}));
vi.mock('../../src/app/staff/[employmentId]/DeductionAgreementsSection', () => ({ DeductionAgreementsSection: () => null }));
vi.mock('../../src/app/staff/[employmentId]/DocumentsSection', () => ({ DocumentsSection: () => null }));

vi.mock('../../src/lib/viewing-store-page', () => ({ viewingStoreFor: async () => ({ storeId: 's1' }) }));
vi.mock('../../src/app/admin/users/[personId]/permissions', () => ({ PermissionsSection: () => null }));
vi.mock('../../src/app/admin/users/actions', () => ({ assignRoleAction: vi.fn(), linkFirebaseAction: vi.fn(), resetApprovalPinCapAction: vi.fn(), setStoreScopeAction: vi.fn(), unlinkCredentialAction: vi.fn() }));
vi.mock('../../src/app/admin/users/[personId]/InviteForms', () => ({ InviteForm: () => null, NewLinkButton: () => null }));
vi.mock('../../src/app/admin/users/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withOrgPrincipal: async () => ({ capped: false, cappedAt: null }),
  listUsers: async () => ({ rows: [], rolelessTotal: 0, page: 1, pageSize: 50, total: 0 }),
  userDetail: async () => ({
    person: { id: 'p-2', displayName: 'Sample Person', role: H.role, grantedAt: null },
    pinResetPending: false,
    stores: [{ id: 's1', name: 'North', code: 'N', inScope: true }, { id: 's2', name: 'South', code: 'S', inScope: true }],
    grants: [], credentials: [], openJobs: H.jobs, blocks: [],
  }),
}));

async function staffPage(search: Record<string, string> = {}): Promise<string> {
  const mod = await import('../../src/app/staff/[employmentId]/page');
  return renderToStaticMarkup((await mod.default({ params: Promise.resolve({ employmentId: 'emp-1' }), searchParams: Promise.resolve(search) })) as never);
}
async function personPage(): Promise<string> {
  const mod = await import('../../src/app/admin/users/[personId]/page');
  return renderToStaticMarkup((await mod.default({ params: Promise.resolve({ personId: 'p-2' }), searchParams: Promise.resolve({}) })) as never);
}
const positionsCard = (html: string) => /<h2 class="font-medium">Positions<\/h2>([\s\S]*?)<\/section>/.exec(html)![1]!;

const ONE = { id: 'emp-1', storeId: 's1', positions: [{ name: 'Cook', isPrimary: false }, { name: 'Server', isPrimary: true }] };
const TWO = { id: 'emp-2', storeId: 's2', positions: [] };

beforeAll(async () => {
  await import('../../src/app/staff/[employmentId]/page');
  await import('../../src/app/admin/users/[personId]/page');
  await import('../../src/app/admin/users/page');
}, 120_000);

beforeEach(() => {
  H.allowedAt = new Set(['store-1', 's1', 's2']);
  H.role = 'staff';
  H.jobs = [ONE];
});

describe('staff record header', () => {
  it('positions, store, status and start date are one text, followed by the Edit positions button', async () => {
    const html = await staffPage();
    expect(html).toMatch(/<span[^>]*>Server \(primary\), Cook · North · Regular · Started [^<]+<\/span><button data-window="Edit positions"/);
  });

  it('?edit=positions opens the window; without it the window stays closed', async () => {
    expect(await staffPage({ edit: 'positions' })).toContain('data-window="Edit positions" data-open="true"');
    expect(await staffPage()).toContain('data-window="Edit positions" data-open="false"');
  });

  it('without the permission there is no button and nothing opens', async () => {
    H.allowedAt = new Set();
    expect(await staffPage({ edit: 'positions' })).not.toContain('Edit positions');
  });
});

describe('the Positions card on a person', () => {
  it('one record: no store name, main position first, and a button to that record', async () => {
    const card = positionsCard(await personPage());
    expect(card).toContain('Server (primary), Cook');
    expect(card).not.toContain('North');
    expect(card).toContain('href="/staff/emp-1?edit=positions"');
  });

  it('two records: each names its store, and one with none says so', async () => {
    H.jobs = [ONE, TWO];
    const card = positionsCard(await personPage());
    for (const words of ['North', 'South', 'No position yet', 'href="/staff/emp-1?edit=positions"', 'href="/staff/emp-2?edit=positions"']) expect(card).toContain(words);
  });

  it('no open record: one line, no button', async () => {
    H.jobs = [];
    const card = positionsCard(await personPage());
    expect(card).toContain('No open staff record');
    expect(card).not.toContain('<a ');
  });

  it('the button shows only at a store where the viewer may set positions', async () => {
    H.jobs = [ONE, TWO];
    H.allowedAt = new Set(['s2']);
    const card = positionsCard(await personPage());
    expect(card).not.toContain('/staff/emp-1');
    expect(card).toContain('/staff/emp-2?edit=positions');
  });

  it('a manager with no old positions gets no button, as on the staff page', async () => {
    H.role = 'manager';
    H.jobs = [TWO];
    expect(positionsCard(await personPage())).not.toContain('<a ');
  });
});

describe('Users and roles list', () => {
  it('has a Positions button in the title row', async () => {
    const mod = await import('../../src/app/admin/users/page');
    const html = renderToStaticMarkup((await mod.default({ searchParams: Promise.resolve({}) })) as never);
    expect(html).toMatch(/data-wrap-actions="true"><a href="\/staff\?view=positions"[^>]*>Positions<\/a>/);
  });
});

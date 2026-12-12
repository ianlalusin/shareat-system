/**
 * T-694 - set up a PARTNER company in one guided run: a franchise (Padre Garcia) or a licensee (ShareAt Davao). The screen `/partners/setup` calls this; `scripts/onboard-franchise.ts`
 * stays for rehearsals. C:\shareat\694-spec.md (Ian, 10 Dec 2026); the licensee branch is T-693.
 *
 * ## Dry run first, then Confirm, and it is safe to run again
 *  - `dryRun: true` writes NOTHING and returns the plan: every step is `done` (already there) or `todo` (this run would add it).
 *  - A run on a COMPLETE company writes nothing and says `already-set-up`.
 *  - A run on a HALF-SET-UP company (the code exists, a step is missing) finishes only what is missing and says `resumed`. Each step reads before it writes: the company by code, the first
 *    admin and the owner by their email, the store by code, each staff member by name, the agreement, the customer and the rate.
 *  - NEVER creates twice: the same code under another name, a company that is the other kind, or one tied to another company is refused in words before anything is written.
 *
 * ## Two kinds
 *  - Licensee: no commissary, nobody of ours inside it. The owner is the company's first admin; the agreement (percentage, billing day, the customer on OUR books) is `licence_agreements`.
 *  - Franchise: the existing `onboardFranchiseOrganization` (steps 1-10) does a fresh company and the commissary side. This module adds the RESUME of steps 3-7 for a company whose agreement is
 *    missing (which that function refuses as "partly set up") and then lets it finish steps 8-10.
 *
 * Owner path: it opens its own system transaction, like `onboardFranchiseOrganization` (a new company has no principal yet). Reachable only from a signed-in super admin.
 */
import { accessRepo, auditLogRepo, customersRepo, employmentRepo, franchiseRepo, licenceRepo, organizationsRepo, personsRepo, storesRepo, systemTransaction, type Tx } from '@shareat/db';
import { can, SUPER_ADMIN_ONLY_CAPABILITIES, type Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { decimal } from '@shareat/core/money';
import { createStore } from '../stores/service';
import { activateAccount, createEmployment, createPerson, nameKey, normaliseName } from '../people';
import { refuse } from '../shared/refusal';
import { createCustomer } from '../customers';
import { createFirstAdmin, createOrganization } from './index';
import { onboardFranchiseOrganization } from './onboard-franchise';
import type { OnboardingFile, OnboardingStaff } from './onboarding-file';

export interface PartnerPerson {
  readonly last: string;
  readonly first: string;
  readonly middle: string | null;
}
export interface PartnerContact extends PartnerPerson {
  readonly email: string;
}
export interface PartnerStaff extends PartnerPerson {
  readonly position: OnboardingStaff['position'];
}

export interface PartnerSetupInput {
  readonly kind: 'franchise' | 'licensee';
  /** The signed-in person: must hold the super-admin capabilities in the licensor company. */
  readonly byPersonId: string;
  /** The licensor / franchisor company's code (the company the signed-in person acts for). */
  readonly licensorOrgCode: string;
  readonly org: { readonly code: string; readonly name: string };
  readonly store: { readonly code: string; readonly name: string; readonly address: string | null };
  /** Licensee: the company's first admin. Franchise: the owner (manager role, no employment). */
  readonly owner: PartnerContact;
  readonly staff: readonly PartnerStaff[];
  /** The first date the licensor may see the partner's sales. */
  readonly salesVisibleFrom: string;
  readonly licensee?: {
    /** The customer on OUR books the fee is billed to. */
    readonly customerName: string;
    /** '3' or '3.25': percent of gross sales. */
    readonly ratePercent: string;
    /** The first of a month the percentage starts. */
    readonly rateFrom: string;
    readonly billingDay: number;
  };
  readonly franchise?: {
    /** Our own person inside the franchise company (admin there). Needs an email that belongs to no one else. */
    readonly franchisorPerson: PartnerContact;
    readonly commissary: OnboardingFile['commissary'];
  };
}

export interface PartnerStep {
  readonly key: string;
  readonly label: string;
  /** `done` = already there; `todo` = a dry run says it would be added; `added` = this run added it. */
  readonly state: 'done' | 'todo' | 'added';
}

export interface PartnerSetupResult {
  readonly status: 'dry-run' | 'created' | 'resumed' | 'already-set-up';
  readonly orgCode: string;
  readonly steps: readonly PartnerStep[];
  readonly orgId?: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isReal = (v: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

function checkInput(input: PartnerSetupInput): void {
  const blank = (s: string, what: string) => {
    if (s.trim() === '') throw refuse(`partner setup: ${what} is blank.`, `Fill in ${what}.`);
  };
  blank(input.org.code, 'the company code');
  blank(input.org.name, 'the company name');
  blank(input.store.code, 'the store code');
  blank(input.store.name, 'the store name');
  for (const [who, p] of [['the owner', input.owner]] as const) {
    blank(p.last, `${who}’s last name`);
    blank(p.first, `${who}’s first name`);
    if (!EMAIL.test(p.email.trim())) throw refuse(`partner setup: ${who} email invalid.`, `Enter ${who}’s email address.`);
  }
  input.staff.forEach((s, i) => {
    blank(s.last, `staff ${i + 1}’s last name`);
    blank(s.first, `staff ${i + 1}’s first name`);
  });
  if (!isReal(input.salesVisibleFrom)) throw refuse('partner setup: salesVisibleFrom is not a date.', 'Enter the date we may start seeing their sales, as YYYY-MM-DD.');
  if (input.kind === 'licensee') {
    const l = input.licensee;
    if (!l) throw refuse('partner setup: licensee settings missing.', 'Fill in the licensee settings: the customer, the percentage, the start month and the billing day.');
    blank(l.customerName, 'the customer name the fee is billed to');
    if (!/^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/.test(l.ratePercent.trim())) {
      throw refuse('partner setup: percentage invalid.', 'Enter the percentage as a number from 0 to 100, with at most 2 decimals (for example 3).');
    }
    if (!isReal(l.rateFrom) || !l.rateFrom.endsWith('-01')) throw refuse('partner setup: rateFrom not the first of a month.', 'The percentage starts on the first day of a month.');
    if (!Number.isInteger(l.billingDay) || l.billingDay < 1 || l.billingDay > 28) throw refuse('partner setup: billing day out of range.', 'The billing day is a day of the month from 1 to 28.');
  } else {
    const f = input.franchise;
    if (!f) throw refuse('partner setup: franchise settings missing.', 'Fill in the franchise settings: our person in the company and the commissary names.');
    blank(f.franchisorPerson.last, 'our person’s last name');
    blank(f.franchisorPerson.first, 'our person’s first name');
    if (!EMAIL.test(f.franchisorPerson.email.trim())) throw refuse('partner setup: franchisor email invalid.', 'Enter an email address for our person in the new company.');
    blank(f.commissary.customerName, 'the customer name');
    blank(f.commissary.supplierName, 'the supplier name');
    blank(f.commissary.priceListName, 'the price list name');
  }
}

/** Throws unless `by` is a super-admin-capability holder in the licensor company; returns the licensor. */
async function licensorFor(tx: Tx, input: PartnerSetupInput): Promise<{ licensor: { id: string; code: string }; by: Actor }> {
  const licensor = await organizationsRepo.getOrgByCode(tx, input.licensorOrgCode);
  if (!licensor) throw refuse('partner setup: licensor code names no company.', 'Your company could not be found, so nothing was written.');
  const by: Actor = { personId: input.byPersonId, orgId: licensor.id };
  for (const capability of SUPER_ADMIN_ONLY_CAPABILITIES) {
    if (!(await can(tx, by, capability, {}))) {
      throw refuse('partner setup: the person lacks the super-admin capabilities.', 'Only an owner (super admin) of the company can set up a partner company, so nothing was written.');
    }
  }
  return { licensor: { id: licensor.id, code: licensor.code }, by };
}

interface Foundation {
  steps: PartnerStep[];
  orgId: string | undefined;
  storeId: string | undefined;
  adminPersonId: string | undefined;
  wrote: boolean;
}

/**
 * The company, its first admin, its store, its owner (franchise only) and its staff, each read before it is written. In a dry run nothing is written and a missing company makes every
 * later step `todo` without reading further.
 */
async function ensureFoundation(
  tx: Tx,
  input: PartnerSetupInput,
  admin: PartnerContact,
  ownerAsManager: PartnerContact | null,
  dryRun: boolean,
): Promise<Foundation> {
  const f: Foundation = { steps: [], orgId: undefined, storeId: undefined, adminPersonId: undefined, wrote: false };
  const mark = (key: string, label: string, done: boolean) => f.steps.push({ key, label, state: done ? 'done' : 'todo' });

  // Company.
  const existing = await organizationsRepo.getOrgByCode(tx, input.org.code);
  if (existing && existing.name !== input.org.name) {
    throw refuse(
      'partner setup: the code exists under a different name.',
      `A company with the code ${input.org.code} already exists under a different name. Codes are permanent, so nothing was written.`,
    );
  }
  mark('company', `Company ${input.org.name} (code ${input.org.code}), with its chart of accounts, expense categories, fiscal months and the six canonical positions`, !!existing);
  let orgId = existing?.id;
  if (!orgId) {
    if (dryRun) {
      mark('admin', `First admin ${admin.last}, ${admin.first} (${admin.email})`, false);
      mark('store', `Store ${input.store.name} (code ${input.store.code}) and its default stock room`, false);
      if (ownerAsManager) mark('owner', `Owner ${ownerAsManager.last}, ${ownerAsManager.first} (manager role, no employment record)`, false);
      mark('staff', `Staff: ${input.staff.length} (staff codes are issued automatically)`, input.staff.length === 0);
      return f;
    }
    orgId = (await createOrganization(tx, { code: input.org.code, name: input.org.name })).orgId;
    f.wrote = true;
  }
  f.orgId = orgId;

  // First admin, found by email.
  const adminLabel = `First admin ${admin.last}, ${admin.first} (${admin.email})`;
  const hit = await personsRepo.findPersonByEmail(tx, admin.email);
  if (hit && hit.orgId !== orgId) {
    throw refuse('partner setup: the admin email belongs to a person in another company.', `The email ${admin.email} already belongs to a person in another company. Use a different email address; nothing was written.`);
  }
  let adminPersonId = hit?.personId;
  mark('admin', adminLabel, !!adminPersonId);
  if (!adminPersonId && !dryRun) {
    if (await organizationsRepo.orgHasAnyRole(tx, orgId)) {
      throw refuse(
        'partner setup: the company has people but not this admin.',
        `The company ${input.org.code} already has people, but not ${admin.email}. A person has to look at it; nothing was written.`,
      );
    }
    const fp = normaliseName({ lastName: admin.last, firstName: admin.first, middleName: admin.middle });
    const made = await createFirstAdmin(tx, { orgId, name: { lastName: fp.lastName, firstName: fp.firstName, middleName: fp.middleName ?? null } });
    await personsRepo.insertEmailIdentity(tx, made.personId, admin.email);
    adminPersonId = made.personId;
    f.wrote = true;
  }
  f.adminPersonId = adminPersonId;
  const adminActor: Actor | null = adminPersonId ? { personId: adminPersonId, orgId } : null;

  // Store (and its default room), found by code.
  const stores = await storesRepo.listForOrg(tx, orgId);
  let store = stores.find((s) => s.code === input.store.code);
  mark('store', `Store ${input.store.name} (code ${input.store.code}) and its default stock room`, !!store);
  if (!store && !dryRun) {
    if (!adminActor) throw refuse('partner setup: no admin to create the store.', 'The store needs the company’s admin first; nothing was written.');
    const made = await createStore(tx, adminActor, { code: input.store.code, name: input.store.name });
    if (input.store.address && input.store.address.trim() !== '') await storesRepo.updateStore(tx, orgId, made.storeId, { address: input.store.address.trim() });
    store = (await storesRepo.listForOrg(tx, orgId)).find((s) => s.id === made.storeId);
    f.wrote = true;
  }
  f.storeId = store?.id;

  // Owner as a manager (franchise only): found by email.
  if (ownerAsManager) {
    const label = `Owner ${ownerAsManager.last}, ${ownerAsManager.first} (manager role, no employment record)`;
    const o = await personsRepo.findPersonByEmail(tx, ownerAsManager.email);
    if (o && o.orgId !== orgId) {
      throw refuse('partner setup: the owner email belongs to a person in another company.', `The email ${ownerAsManager.email} already belongs to a person in another company. Use a different email address; nothing was written.`);
    }
    mark('owner', label, !!o);
    if (!o && !dryRun) {
      if (!adminPersonId || !store) throw refuse('partner setup: no admin or store for the owner.', 'The owner needs the admin and the store first; nothing was written.');
      const ow = normaliseName({ lastName: ownerAsManager.last, firstName: ownerAsManager.first, middleName: ownerAsManager.middle });
      const owner = await personsRepo.insertPerson(tx, { orgId, name: { lastName: ow.lastName, firstName: ow.firstName, middleName: ow.middleName ?? null } });
      await accessRepo.insertRole(tx, { personId: owner.id, orgId, role: 'manager', grantedBy: adminPersonId });
      await accessRepo.grantStoreScope(tx, { personId: owner.id, storeId: store.id, grantedBy: adminPersonId, source: 'manual' });
      await personsRepo.insertEmailIdentity(tx, owner.id, ownerAsManager.email);
      f.wrote = true;
    }
  }

  // Staff, found by name; only the missing ones are added.
  const have = new Set((await personsRepo.nameCandidates(tx, { orgId })).map((c) => nameKey(c.displayName)));
  const missing = input.staff.filter((s) => {
    const n = normaliseName({ lastName: s.last, firstName: s.first, middleName: s.middle });
    return !have.has(nameKey(`${n.lastName} ${n.firstName}`));
  });
  mark('staff', `Staff: ${input.staff.length}${missing.length > 0 && missing.length < input.staff.length ? ` (${missing.length} still to add)` : ''} (staff codes are issued automatically)`, missing.length === 0);
  if (missing.length > 0 && !dryRun) {
    if (!adminActor || !store) throw refuse('partner setup: no admin or store for the staff.', 'The staff need the admin and the store first; nothing was written.');
    const startedOn = toBusinessDate();
    for (const s of missing) {
      const position = await employmentRepo.findPositionByName(tx, orgId, null, s.position);
      if (!position) throw refuse(`partner setup: position "${s.position}" is missing.`, `The position ${s.position} is missing in the new company, so nothing was written.`);
      const person = await createPerson(tx, adminActor, { storeId: store.id, name: { lastName: s.last, firstName: s.first, middleName: s.middle } });
      const employment = await createEmployment(tx, adminActor, {
        storeId: store.id,
        personId: person.id,
        employmentStatus: 'probationary',
        startedOn,
        positionIds: [position.id],
        primaryPositionId: position.id,
      });
      await activateAccount(tx, adminActor, { employmentId: employment.id });
    }
    f.wrote = true;
  }
  return f;
}

function statusFor(existedBefore: boolean, wrote: boolean, dryRun: boolean): PartnerSetupResult['status'] {
  if (dryRun) return wrote ? 'dry-run' : 'already-set-up';
  if (!existedBefore) return 'created';
  return wrote ? 'resumed' : 'already-set-up';
}

async function runLicensee(input: PartnerSetupInput, dryRun: boolean): Promise<PartnerSetupResult> {
  const l = input.licensee!;
  return systemTransaction(async (tx) => {
    const { licensor, by } = await licensorFor(tx, input);
    const before = await organizationsRepo.getOrgByCode(tx, input.org.code);
    if (before) {
      if (await franchiseRepo.getAgreement(tx, before.id)) {
        throw refuse('partner setup: the company is a franchise.', `The company ${input.org.code} is a franchise, not a licensee. A company is one or the other; nothing was written.`);
      }
      const other = await licenceRepo.getAgreementByLicensee(tx, before.id);
      if (other && other.orgId !== licensor.id) {
        throw refuse('partner setup: the company is a licensee of another company.', `The company ${input.org.code} is already tied to another company. Nothing was written.`);
      }
    }

    const found = await ensureFoundation(tx, input, input.owner, null, dryRun);
    const steps = [...found.steps];
    const mark = (key: string, label: string, done: boolean) => steps.push({ key, label, state: done ? 'done' : 'todo' });
    let wrote = found.wrote;

    // The customer on OUR books the fee is billed to: found by name; a plain customer (no counterparty link, nothing to do with trade orders).
    const customers = await customersRepo.listCustomers(tx, licensor.id);
    const sameName = customers.find((c) => c.name.trim().toLowerCase() === l.customerName.trim().toLowerCase());
    mark('customer', `Customer ${l.customerName} on our books (the fee is billed to it)`, !!sameName);
    let customerId = sameName?.id;
    if (!customerId && !dryRun) {
      customerId = (await createCustomer(tx, by, { name: l.customerName })).id;
      wrote = true;
    }

    // The agreement.
    const agreement = found.orgId ? await licenceRepo.getAgreementByLicensee(tx, found.orgId) : undefined;
    mark('agreement', `Licence agreement: ${input.org.name} is a licensee of ${licensor.code}; billing day ${l.billingDay}; sales visible from ${input.salesVisibleFrom}`, !!agreement);
    let agreementId = agreement?.id;
    if (!agreementId && !dryRun && found.orgId && customerId) {
      agreementId = (await licenceRepo.insertAgreement(tx, { orgId: licensor.id, licenseeOrgId: found.orgId, customerId, billingDay: l.billingDay, salesVisibleFrom: input.salesVisibleFrom })).id;
      wrote = true;
    }

    // The first percentage.
    const rates = agreementId ? await licenceRepo.listRates(tx, licensor.id, agreementId) : [];
    mark('rate', `Percentage ${l.ratePercent.trim()}% of gross sales from ${l.rateFrom}, no VAT`, rates.length > 0);
    if (rates.length === 0 && !dryRun && agreementId) {
      await licenceRepo.insertRate(tx, { orgId: licensor.id, agreementId, effectiveFrom: l.rateFrom, ratePercent: decimal(l.ratePercent.trim(), '5,2'), setBy: by.personId });
      wrote = true;
    }

    const status = statusFor(!!before, dryRun ? steps.some((s) => s.state === 'todo') : wrote, dryRun);
    if (!dryRun && wrote && found.orgId) {
      await auditLogRepo.append(tx, licensor.id, {
        actorPersonId: by.personId,
        action: before ? 'onboard.partner_resumed' : 'onboard.licensee',
        storeId: null,
        entityId: found.orgId,
        before: null,
        after: { kind: 'licensee', orgCode: input.org.code, orgName: input.org.name, storeCode: input.store.code, staffCount: input.staff.length, ratePercent: l.ratePercent.trim(), rateFrom: l.rateFrom, billingDay: l.billingDay, steps: steps.map((s) => `${s.key}:${s.state}`) },
        source: 'web',
      });
    }
    return { status, orgCode: input.org.code, steps, ...(found.orgId ? { orgId: found.orgId } : {}) };
  });
}

function fileFor(input: PartnerSetupInput): OnboardingFile {
  const f = input.franchise!;
  return {
    mock: false,
    franchisorOrgCode: input.licensorOrgCode,
    org: input.org,
    // The store-map ids are for the master-data load (a later step); the screen does not know them.
    store: { code: input.store.code, name: input.store.name, v1StoreId: 'set-at-master-data-load', posStoreId: 'set-at-master-data-load' },
    franchisorPerson: f.franchisorPerson,
    owner: input.owner,
    staff: input.staff as readonly OnboardingStaff[],
    agreement: { salesVisibleFrom: input.salesVisibleFrom },
    commissary: f.commissary,
  };
}

async function runFranchise(input: PartnerSetupInput, dryRun: boolean): Promise<PartnerSetupResult> {
  const f = input.franchise!;
  // Look first (read-only): is this company new, complete, or half set up?
  const state = await systemTransaction(async (tx) => {
    const { licensor } = await licensorFor(tx, input);
    const org = await organizationsRepo.getOrgByCode(tx, input.org.code);
    if (!org) return { kind: 'new' as const, licensorId: licensor.id };
    if (org.name !== input.org.name) {
      throw refuse('partner setup: the code exists under a different name.', `A company with the code ${input.org.code} already exists under a different name. Codes are permanent, so nothing was written.`);
    }
    if (await licenceRepo.getAgreementByLicensee(tx, org.id)) {
      throw refuse('partner setup: the company is a licensee.', `The company ${input.org.code} is a licensee, not a franchise. A company is one or the other; nothing was written.`);
    }
    const agreement = await franchiseRepo.getAgreement(tx, org.id);
    return { kind: agreement ? ('complete' as const) : ('half' as const), licensorId: licensor.id, orgId: org.id };
  });

  const asSteps = (plan: readonly string[], done: boolean): PartnerStep[] => plan.map((label, i) => ({ key: `line${i}`, label, state: done ? 'done' : 'todo' }));

  let resumed: Foundation | null = null;
  if (state.kind === 'half') {
    // The company exists but its agreement is missing: finish steps 3-7 (each read before written), then let the franchise function do 8-10.
    resumed = await systemTransaction(async (tx) => {
      const { licensor, by } = await licensorFor(tx, input);
      const found = await ensureFoundation(tx, input, f.franchisorPerson, input.owner, dryRun);
      if (!dryRun && found.adminPersonId && !(await franchiseRepo.getAgreement(tx, state.orgId))) {
        await franchiseRepo.insertAgreement(tx, { franchiseeOrgId: state.orgId, franchisorOrgId: licensor.id, franchisorPersonId: found.adminPersonId, salesVisibleFrom: input.salesVisibleFrom });
        found.steps.push({ key: 'agreement', label: `Franchise agreement: ${input.org.name} is a franchisee of ${licensor.code}; sales visible from ${input.salesVisibleFrom}`, state: 'todo' });
        found.wrote = true;
      } else if (dryRun) {
        found.steps.push({ key: 'agreement', label: `Franchise agreement: ${input.org.name} is a franchisee of ${licensor.code}; sales visible from ${input.salesVisibleFrom}`, state: 'todo' });
        found.wrote = true;
      }
      if (!dryRun && found.wrote) {
        await auditLogRepo.append(tx, licensor.id, {
          actorPersonId: by.personId,
          action: 'onboard.partner_resumed',
          storeId: null,
          entityId: state.orgId,
          before: null,
          after: { kind: 'franchise', orgCode: input.org.code, steps: found.steps.map((s) => `${s.key}:${s.state}`) },
          source: 'web',
        });
      }
      return found;
    });
    if (dryRun) {
      return { status: 'dry-run', orgCode: input.org.code, steps: [...resumed.steps, { key: 'commissary', label: 'Then the commissary side: the customer and price list on our books, the supplier and item mirror on theirs (each checked before it is written)', state: 'todo' }], orgId: state.orgId };
    }
  }

  const result = await onboardFranchiseOrganization({ file: fileFor(input), byPersonId: input.byPersonId }, { dryRun });
  if (result.status === 'dry-run') return { status: 'dry-run', orgCode: result.orgCode, steps: asSteps(result.plan, false), ...(result.orgId ? { orgId: result.orgId } : {}) };
  if (result.status === 'already-onboarded') {
    return { status: 'already-set-up', orgCode: result.orgCode, steps: asSteps(result.plan, true), ...(result.orgId ? { orgId: result.orgId } : {}) };
  }
  return {
    status: state.kind === 'new' ? 'created' : 'resumed',
    orgCode: result.orgCode,
    steps: [...(resumed?.steps ?? []), ...asSteps(result.plan, false)],
    ...(result.orgId ? { orgId: result.orgId } : {}),
  };
}

/** Plan (dryRun) or do the setup of a partner company. Re-run safe; resumes a half-set-up company. Super admin only, checked here against the licensor company. */
export async function setUpPartnerCompany(input: PartnerSetupInput, options: { dryRun: boolean }): Promise<PartnerSetupResult> {
  checkInput(input);
  const result = input.kind === 'licensee' ? await runLicensee(input, options.dryRun) : await runFranchise(input, options.dryRun);
  // A real run reports what it did: a step that was to do is now added.
  if (options.dryRun) return result;
  return { ...result, steps: result.steps.map((s) => (s.state === 'todo' ? { ...s, state: 'added' as const } : s)) };
}

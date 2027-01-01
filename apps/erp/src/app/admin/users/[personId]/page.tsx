// busiest-first: pending Admin-PIN approvals first; Role, Store access and the rest are setup cards. (T-683)
import { notFound } from 'next/navigation';
import { pinAttemptsRepo } from '@shareat/db';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { logger } from '@shareat/core/logger';
import { ROLES, ROLE_LABEL } from '@shareat/auth';
import { requirePageAccess } from '../../../../lib/page-access';
import { viewingStoreFor } from '../../../../lib/viewing-store-page';
import {
  assignRoleAction,
  linkFirebaseAction,
  resetApprovalPinCapAction,
  setStoreScopeAction,
  unlinkCredentialAction,
} from '../actions';
import { foldActiveGrants, grantSummaryLine, userDetail, withOrgPrincipal } from '../lib';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { Badge, ConfirmDestructive, Field, FlashBanner, Input, Select, SignalTip, Table, Td, Th } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import {
  ADMIN_ASSIGN_ROLE_RULES,
  ADMIN_LINK_FIREBASE_RULES,
  ADMIN_UNLINK_RULES,
  nativeAttrs,
} from '@shareat/domain/field-rules';
import { withFlash } from '@/lib/flash';
import { BUTTON_LINK, NAV_LINK } from '@/components/action-link';
import { ActionIcon } from '@/components/ui/action-icons';
import { actionsAllowed } from '@/lib/action-access';
import { positionsLine } from '../../../staff/role-title';
import { PermissionsSection } from './permissions';
import { InviteForm, NewLinkButton } from './InviteForms';

export const metadata = { title: 'User access — Shareat System' };
export const dynamic = 'force-dynamic';

/** One bordered card; every block on this screen uses it so they read as one system. */
const SECTION = 'space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800';

export default async function UserAccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ personId: string }>;
  searchParams: Promise<{ error?: string; ok?: string; store?: string }>;
}) {
  const { personId } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/admin/users/${personId}`);
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;
  const detail = await userDetail(actor.orgId, personId);
  if (!detail) notFound();

  const { person, stores, grants, credentials, openJobs, pinResetPending } = detail;
  // T-759: Invite shows only for a role that may use email sign-in (the same rule sign-in applies) and never for yourself.
  const hasEmailLogin = credentials.some((c) => c.kind === 'firebase');
  const mayInvite = person.role !== null && person.role !== undefined && ['manager', 'admin', 'super_admin'].includes(person.role) && actor.personId !== personId;
  // T-771 S5: the store the Permissions list is judged at is the TOP BAR's (`?store=` stays a one-load override, through the helper). The list is judged at it
  // whether or not this person works there (`stores` is every store of the org), so there is no in-page picker. No store at all (none in the org) = no list.
  let permissionStoreId: string | null = null;
  if (stores.length > 0) {
    const viewing = await viewingStoreFor(actor, typeof sp.store === 'string' ? sp.store : undefined, stores);
    if ('refusal' in viewing) return viewing.refusal;
    permissionStoreId = viewing.storeId;
  }
  // T-416: is this person's administrator-PIN approval bucket capped right now (auto-lift applied)?
  // Informational banner only: if the status read fails the page still renders, just without the banner.
  const approvalCap = await withOrgPrincipal(actor.orgId, (tx) => pinAttemptsRepo.statusForActor(tx, actor.orgId, personId)).catch((err: unknown): { capped: boolean; cappedAt: Date | null } => {
    logger.warn({ err }, 'admin/users: could not read the approval-PIN cap status; rendering without the banner');
    return { capped: false, cappedAt: null };
  });
  const isSelf = actor.personId === personId;
  const activeGrants = grants.filter((g) => g.revokedAt === null);
  const scopedCount = stores.filter((s) => s.inScope).length;
  // T-349 / DEF-456 §3.4 — one line per capability and store; a covered 'position' row folds into
  // its covering 'grant'/'owner' row's line instead of listing on its own.
  const foldedGrants = foldActiveGrants(activeGrants);
  const storeNameById = new Map(stores.map((s) => [s.id, s.name]));
  // The button follows the staff page's own rule: setPositionsAction at that record's store, and a manager or above is edited only to remove old positions.
  const roleOnly = person.role === 'manager' || person.role === 'admin' || person.role === 'super_admin';
  const jobs = await Promise.all(
    openJobs.map(async (j) => ({
      ...j,
      editable:
        (!roleOnly || j.positions.length > 0) &&
        (await actionsAllowed(actor, ['staff/actions.ts:setPositionsAction'], j.storeId))['staff/actions.ts:setPositionsAction'],
    })),
  );

  return (
    <Page view="detail" sectioned density="table">
      <div>
        <a data-screen-return href="/admin/users" className={`${NAV_LINK} text-neutral-500 dark:text-neutral-400`}>
          Users and roles
        </a>
        <h1 className="mt-1 text-2xl font-semibold">{person.displayName}</h1>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          {person.role ? (
            <>
              {ROLE_LABEL[person.role]}
              {person.grantedAt && ` since ${formatBusinessDateTime(person.grantedAt, { dateStyle: 'long' })}`}
            </>
          ) : (
            'No role — authorized for nothing'
          )}{' '}
          · {scopedCount} store{scopedCount === 1 ? '' : 's'} ·{' '}
          {grantSummaryLine(foldedGrants.map((fg) => fg.grant))}
        </p>
        {/* T-612 seam: the account-status row (Inactive / Active / Suspended / Ended) goes here, between the summary line and the staff link. No logic yet. */}
        <p className="mt-1 text-sm">
          {openJobs.length === 0 ? (
            <a href="/staff" className={NAV_LINK}>
              No open staff record. Open Staff
            </a>
          ) : (
            openJobs.map((j) => (
              <a key={j.id} href={`/staff/${j.id}`} className={`${NAV_LINK} mr-4`}>
                Staff record{openJobs.length > 1 ? ` — ${storeNameById.get(j.storeId) ?? 'a store'}` : ''}
              </a>
            ))
          )}
        </p>
      </div>

      <FlashBanner flash={sp} />

      {approvalCap.capped && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">Administrator-PIN approvals</h2>
          <p className="text-sm text-warning-ink">
            Capped since {approvalCap.cappedAt ? formatBusinessDateTime(approvalCap.cappedAt) : 'earlier today'}. Too many wrong
            administrator PINs. It lifts by itself after 24 hours.
          </p>
          {isSelf ? (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">Another administrator must clear this.</p>
          ) : (
            <form action={resetApprovalPinCapAction}>
              <input type="hidden" name="personId" value={personId} />
              <SubmitButton icon={null} title="Clear cap on the approval PIN" aria-label="Clear cap on the approval PIN" variant="secondary">
                Clear cap
              </SubmitButton>
            </form>
          )}
        </section>
      )}

      {/* Top: who they are and how they get in. Role + store access on the left, sign-in on the right. */}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <section className={SECTION}>
            <h2 className="font-medium">
              Role
              <SignalTip kind="note" label="Role">
                <span className="block">Appointing an admin needs the Super admin role, and gives them access to every active store at that moment.</span>
                <span className="block">A role change keeps the old role on record, so you can still see what their role was in March.</span>
              </SignalTip>
            </h2>
            {isSelf ? (
              <p className="text-sm text-warning-ink">
                This is you. You cannot change your own role — that is what stops one mis-click locking
                the organisation out of user management. Ask another admin.
              </p>
            ) : (
              <>
                <CheckedForm rules={ADMIN_ASSIGN_ROLE_RULES} action={assignRoleAction} className="flex flex-wrap items-end gap-4">
                  <input type="hidden" name="personId" value={personId} />
                  <Field label="Role" rule={ADMIN_ASSIGN_ROLE_RULES.role} className="flex-1">
                    <Select {...nativeAttrs(ADMIN_ASSIGN_ROLE_RULES.role)} defaultValue={person.role ?? ''} className="w-full">
                      <option value="" disabled>
                        Select
                      </option>
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <SubmitButton variant="primary">
                    {person.role ? 'Change role' : 'Assign role'}
                  </SubmitButton>
                </CheckedForm>
              </>
            )}
          </section>

          <section className={SECTION}>
            <h2 className="font-medium">Positions</h2>
            {jobs.length === 0 ? (
              <p className="text-sm text-neutral-500 dark:text-neutral-400">No open staff record, so no positions.</p>
            ) : (
              <ul className="space-y-4 text-sm">
                {jobs.map((j) => (
                  <li key={j.id} className="flex flex-col items-start gap-2">
                    <div className="min-w-0">
                      {jobs.length > 1 && <p className="font-medium">{storeNameById.get(j.storeId) ?? 'a store'}</p>}
                      <p className="break-words text-neutral-600 dark:text-neutral-400">{positionsLine(j.positions)}</p>
                    </div>
                    {j.editable && (
                      <a href={`/staff/${j.id}?edit=positions`} className={BUTTON_LINK}>
                        <ActionIcon name="edit" />
                        Edit positions
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={SECTION}>
            <h2 className="font-medium">
              Store access
              <SignalTip kind="note" label="Store access">
                <span className="block">To act at a store, a person needs both the permission and access to that store.</span>
                <span className="block">Even an admin only has the stores listed here.</span>
              </SignalTip>
            </h2>
            {stores.length === 0 ? (
              <p className="text-sm text-neutral-500 dark:text-neutral-400">This organisation has no stores yet.</p>
            ) : (
              <Table label="Store access" card={{ title: 'Store', keys: ['Access'] }}>
                <thead>
                  <tr>
                    <Th>Store</Th>
                    <Th>Access</Th>
                    <Th className="text-right">
                      <span className="sr-only">Change</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {stores.map((s) => (
                    <tr key={s.id}>
                      <Td>
                        {s.name} <span className="font-mono text-xs text-neutral-500 dark:text-neutral-400">{s.code}</span>
                      </Td>
                      <Td>{s.inScope ? <Badge tone="success" label="In scope" /> : <Badge tone="closed" label="No access" />}</Td>
                      <Td className="text-right">
                        <form action={setStoreScopeAction} className="inline-block">
                          <input type="hidden" name="personId" value={personId} />
                          <input type="hidden" name="storeId" value={s.id} />
                          <input type="hidden" name="granted" value={s.inScope ? 'false' : 'true'} />
                          {s.inScope ? (
                            <ConfirmDestructive
                              tier="retype"
                              label="Remove"
                              consequence={`Takes ${s.name} out of this person's store scope. They stop seeing that store's records.`}
                              expectedName={person.displayName}
                            />
                          ) : (
                            <SubmitButton variant="secondary">
                              Add
                            </SubmitButton>
                          )}
                        </form>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {person.role !== 'admin' && person.role !== 'super_admin' && scopedCount === stores.length && stores.length > 0 && (
              <p className="text-xs text-warning-ink">
                This person still holds scope for every store. If they were recently demoted from admin,
                those rows were deliberately left in place rather than cut silently — remove any they
                should no longer have.
              </p>
            )}
          </section>
        </div>

        {/**
          * T-237 / DEF-224 — the ways this person can sign in.
          *
          * ⭐ Live credentials only. A revoked one is a dead uid or a dead lookup hash: unlike a
          * revoked grant, which records authority somebody once held, there is no decision anyone
          * makes from it, and it would sit on this screen forever.
          */}
        <section className={SECTION}>
          <div>
            <h2 className="font-medium">
              Sign-in accounts
              <SignalTip kind="note" label="Sign-in accounts">
                <span className="block">How this person gets in.</span>
                <span className="block">Unlinking signs them out everywhere, including terminals, and the account can be linked again later.</span>
              </SignalTip>
            </h2>
          </div>

          {pinResetPending && (
            <p className="text-sm text-warning-ink">
              PIN reset: set a new PIN. Their role was raised, so the old PIN no longer works.
            </p>
          )}

          {credentials.length === 0 ? (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              This person has no way to sign in. Link an email account below, or issue a PIN from{' '}
              <a href="/staff" className="underline underline-offset-2">
                Staff
              </a>
              .
            </p>
          ) : (
            <Table label="Sign-in accounts" card={{ title: 'Account' }}>
              <thead>
                <tr>
                  <Th>Account</Th>
                </tr>
              </thead>
              <tbody>
                {credentials.map((c) => {
                  const store = c.storeId ? stores.find((s) => s.id === c.storeId) : undefined;
                  return (
                    <tr key={c.id}>
                      <Td>
                        <span className="font-medium">
                          {c.kind === 'firebase'
                            ? 'Email account'
                            : c.kind === 'pin'
                              ? `PIN${store ? ` — ${store.name}` : ''}`
                              : `Fingerprint${store ? ` — ${store.name}` : ''}`}
                        </span>
                        <span className="block break-all text-xs text-neutral-500 dark:text-neutral-400">
                          {/* ⚠️ A uid is a name, not a secret — showing it is what lets an administrator
                              tell two accounts apart. A PIN's hashes are never on this page. */}
                          {c.externalId ? <span className="font-mono">{c.externalId}</span> : null}
                          {c.externalId ? ' · ' : ''}
                          added {formatBusinessDateTime(c.createdAt, { dateStyle: 'long' })}
                        </span>
                        {c.kind === 'firebase' && (
                          // ⭐ T-239 / DEF-229 — a revocation records why. Same shape as the revoke form
                          //    on `/staff/[employmentId]/credentials`, so the two read as one system.
                          // ⚠️ `flex-wrap` is load-bearing: on a phone in portrait the input has to drop
                          //    under the account rather than squeeze the uid beside it to nothing.
                          <CheckedForm
                            rules={ADMIN_UNLINK_RULES}
                            action={unlinkCredentialAction}
                            className="mt-4 flex flex-wrap items-end gap-2"
                          >
                            <input type="hidden" name="personId" value={personId} />
                            <input type="hidden" name="credentialId" value={c.id} />
                            <ConfirmDestructive
                              tier="retype"
                              label="Unlink sign-in"
                              reason={{ rule: ADMIN_UNLINK_RULES.reason, label: 'Reason to unlink' }}
                              consequence="Unlinks this sign-in account and signs the person out of every live session."
                              expectedName={person.displayName}
                            />
                          </CheckedForm>
                        )}
                        {c.kind === 'firebase' && actor.personId !== personId && <NewLinkButton personId={personId} />}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}

          {mayInvite && <InviteForm personId={personId} hasLogin={hasEmailLogin} />}

          <details>
            <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">Link by hand</summary>
            <div className="space-y-2">
              <CheckedForm rules={ADMIN_LINK_FIREBASE_RULES} action={linkFirebaseAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="personId" value={personId} />
                <Field
                  label="Link an email account"
                  rule={ADMIN_LINK_FIREBASE_RULES.uid}
                  className="flex-1"
                  note={
                    <>
                      <span className="block">Paste the account ID from the sign-in system. It is not an email address.</span>
                      <span className="block">The person signs in with their own email and password; this only says which person that account belongs to.</span>
                    </>
                  }
                >
                  <Input {...nativeAttrs(ADMIN_LINK_FIREBASE_RULES.uid)} placeholder="Account ID" className="w-full font-mono" />
                </Field>
                <SubmitButton variant="secondary">
                  Link
                </SubmitButton>
              </CheckedForm>
            </div>
          </details>
        </section>
      </div>

      {/* T-695: ONE Permissions table (the T-688 list and the old "Capability grants" card, merged). */}
      <PermissionsSection actor={actor} personId={personId} personName={person.displayName} role={person.role} stores={stores} storeId={permissionStoreId} isSelf={isSelf} />
    </Page>
  );
}

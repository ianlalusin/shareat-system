/**
 * The only place SQL is written for `persons`. T-202 / DEF-131.
 *
 * ⭐ Until this file existed, the only writer of a `persons` row anywhere in the codebase was raw
 * SQL in `scripts/dev-seed.ts:102` — `createEmployment` (T-154) requires an existing `personId`,
 * so a real onboarding screen could not work without this closing first (docs/tasks/202-*.md).
 */
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { persons, type AccountStatus } from '../../schema/persons';
import { personGrants, personRoles, personStoreScope } from '../../schema/access';
import { employments } from '../../schema/employment';
import { LIST_PAGE_SIZE, clampPage, searchCondition, type Paged } from './list-search';

export interface PersonRow {
  id: string;
  orgId: string;
  displayName: string;
  /** T-612: derived from `accountStatus` (`accountStatus = 'active'`); the old `persons.is_active` column is no longer read. */
  isActive: boolean;
  /** ⭐ T-612: pending / active / suspended / ended. */
  accountStatus: AccountStatus;
  /** ⭐ T-304 — explicit, read wherever a caller must not treat a terminal as a person (a role
   *  grant, a staff listing, a headcount). Never inferred from a proxy column. */
  kind: 'person' | 'terminal';
}

/** T-438: the three name parts, already normalised by the domain (trimmed, inner spaces collapsed, blank middle = null). */
export interface PersonNameParts {
  lastName: string;
  firstName: string;
  middleName: string | null;
}

/**
 * T-438: "Last, First M." - the SAME text migration 0207's `persons_name_parts_check` demands. The domain's `formatDisplayName`
 * (people/person-name.ts) is the canonical TypeScript copy; this one exists so no caller can hand `insertPerson` a mismatching
 * pair (the db package cannot import the domain), and the CHECK refuses any drift between the two.
 */
function displayNameFor(n: PersonNameParts): string {
  const initial = n.middleName === null ? '' : ` ${Array.from(n.middleName)[0] ?? ''}.`;
  return `${n.lastName}, ${n.firstName}${initial}`;
}

/** T-612: the old `isActive` field, now derived from the one account status. */
const ACTIVE_NOW = sql<boolean>`${persons.accountStatus} = 'active'`;

export async function insertPerson(
  tx: Tx,
  /** ⭐ T-304 — `kind` defaults to `'person'`; every existing caller is unaffected. Only
   *  `scripts/provision-terminal.ts` ever passes `'terminal'`.
   *  ⭐ T-438 — pass `displayName` (legacy / single-string callers, parts stay NULL) OR `name` (the parts; `displayName` is derived here). */
  input:
    | { orgId: string; displayName: string; kind?: 'person' | 'terminal'; name?: undefined; accountStatus?: AccountStatus }
    | { orgId: string; name: PersonNameParts; kind?: 'person'; displayName?: undefined; accountStatus?: AccountStatus },
): Promise<PersonRow> {
  // ⭐ T-612: omitted = the column default 'active' (the founding admin, a franchise owner, a terminal, the usage author); the hire path passes 'pending'.
  const status = input.accountStatus === undefined ? {} : { accountStatus: input.accountStatus };
  const values =
    input.name !== undefined
      ? {
          ...status,
          orgId: input.orgId,
          displayName: displayNameFor(input.name),
          lastName: input.name.lastName,
          firstName: input.name.firstName,
          middleName: input.name.middleName,
          kind: 'person' as const,
        }
      : { ...status, orgId: input.orgId, displayName: input.displayName, kind: input.kind ?? 'person' };
  const [row] = await tx
    .insert(persons)
    .values(values)
    .returning({
      id: persons.id,
      orgId: persons.orgId,
      displayName: persons.displayName,
      isActive: ACTIVE_NOW,
      accountStatus: persons.accountStatus,
      kind: persons.kind,
    });
  if (!row) throw new Error('insertPerson: insert returned no row');
  return row;
}

/** T-438: the stored parts of one person (all null for a legacy row, a terminal and the usage author). */
export async function getNameParts(tx: Tx, orgId: string, id: string): Promise<{ lastName: string | null; firstName: string | null; middleName: string | null } | undefined> {
  const [row] = await tx
    .select({ lastName: persons.lastName, firstName: persons.firstName, middleName: persons.middleName })
    .from(persons)
    .where(and(eq(persons.id, id), eq(persons.orgId, orgId)))
    .limit(1);
  return row;
}

/** T-438 S2b: write the three parts and the derived display_name together. A terminal is refused by the CHECK as well as by the domain. */
export async function setPersonName(tx: Tx, orgId: string, id: string, name: PersonNameParts): Promise<string> {
  const displayName = displayNameFor(name);
  await tx
    .update(persons)
    .set({ displayName, lastName: name.lastName, firstName: name.firstName, middleName: name.middleName, updatedAt: sql`now()` })
    .where(and(eq(persons.id, id), eq(persons.orgId, orgId)));
  return displayName;
}

/**
 * T-438 N4: every person of kind `person` in the org. The domain keys them (`nameKey`: NFC/NFD-folded accents, hyphens as spaces,
 * order-free) and decides - SQL cannot fold accents without an extension, and a narrowing cap could silently drop the match, so
 * nothing is narrowed or capped here (an org's staff list is thousands of short rows at most).
 */
export async function nameCandidates(tx: Tx, input: { orgId: string }): Promise<PersonRow[]> {
  return tx
    .select({ id: persons.id, orgId: persons.orgId, displayName: persons.displayName, isActive: ACTIVE_NOW, accountStatus: persons.accountStatus, kind: persons.kind })
    .from(persons)
    .where(and(eq(persons.orgId, input.orgId), eq(persons.kind, 'person')))
    .orderBy(asc(persons.displayName));
}

export interface PersonWithAccessRow extends PersonRow {
  /** ⚠️ `null` is a REAL state, not missing data: this person holds no active role, and
   *  `authorize()` denies them everything (`authorize.ts`: *"an unconfigured person is
   *  authorized for NOTHING, not 'staff by default'"*). Nothing in the hire flow assigns a
   *  role, so every newly hired person reads `null` here until someone uses `/admin/users`. */
  role: 'super_admin' | 'admin' | 'manager' | 'staff' | null;
  /** When the active role was granted; `null` whenever `role` is. */
  grantedAt: Date | null;
  storeScopeCount: number;
  activeGrantCount: number;
}

/**
 * T-219 — everyone in the org with their access at a glance, for `/admin/users`.
 *
 * One statement, not a person-by-person fan-out: the two totals are scalar subqueries rather
 * than joins, because joining three one-to-many tables and grouping would multiply rows
 * before it counted them (the classic double-count: two scope rows and two grants produce
 * four of each). A LEFT JOIN onto the active role is safe on its own — the partial unique
 * index behind `activeRoleForPerson` guarantees at most one per (person, org), which the
 * "a second revoked role does not duplicate them" test pins.
 *
 * Org-scoped in the query as well as by RLS — the same belt-and-braces every other repo read
 * here applies.
 */
export async function listWithAccessForOrg(tx: Tx, orgId: string): Promise<PersonWithAccessRow[]> {
  const rows = await tx
    .select({
      id: persons.id,
      orgId: persons.orgId,
      displayName: persons.displayName,
      isActive: ACTIVE_NOW,
      accountStatus: persons.accountStatus,
      kind: persons.kind,
      role: personRoles.role,
      grantedAt: personRoles.grantedAt,
      storeScopeCount: sql<number>`(select count(*)::int from ${personStoreScope} where ${personStoreScope.personId} = ${persons.id})`,
      activeGrantCount: sql<number>`(select count(*)::int from ${personGrants} where ${personGrants.personId} = ${persons.id} and ${personGrants.revokedAt} is null)`,
    })
    .from(persons)
    .leftJoin(
      personRoles,
      and(eq(personRoles.personId, persons.id), eq(personRoles.orgId, orgId), isNull(personRoles.revokedAt)),
    )
    // ⛔ T-304 — a terminal (option (a)'s shared-credential person) is not staff and must never
    // appear on the "everyone in the org with their access" screen. Read directly rather than
    // via `employments` (unlike `v_active_employments`, this listing has no employment join to
    // lean on), so this filter is load-bearing on its own, not a belt-and-braces.
    .where(and(eq(persons.orgId, orgId), eq(persons.kind, 'person')))
    .orderBy(asc(persons.displayName));
  return rows as PersonWithAccessRow[];
}

/**
 * T-737 S4: one page (50) of the `/admin/users` roster, searched by name in the database (the same name expressions as the hire search,
 * persons_display_name_trgm_idx / persons_full_name_trgm_idx; under row security the org btree serves it, spec ruling 6), plus how many people
 * in the WHOLE org hold no role (the banner counts everyone, not the page).
 */
export async function listWithAccessPage(tx: Tx, orgId: string, f: { q?: string; page?: number } = {}): Promise<Paged<PersonWithAccessRow> & { rolelessTotal: number }> {
  const where = personsSearchWhere(orgId, f.q ?? '');
  const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(persons).where(where);
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(persons)
    .leftJoin(personRoles, and(eq(personRoles.personId, persons.id), eq(personRoles.orgId, orgId), isNull(personRoles.revokedAt)))
    .where(and(eq(persons.orgId, orgId), eq(persons.kind, 'person'), isNull(personRoles.id)));
  const total = c?.n ?? 0;
  const page = clampPage(f.page ?? 1, total);
  const rows = await tx
    .select({
      id: persons.id,
      orgId: persons.orgId,
      displayName: persons.displayName,
      isActive: ACTIVE_NOW,
      accountStatus: persons.accountStatus,
      kind: persons.kind,
      role: personRoles.role,
      grantedAt: personRoles.grantedAt,
      storeScopeCount: sql<number>`(select count(*)::int from ${personStoreScope} where ${personStoreScope.personId} = ${persons.id})`,
      activeGrantCount: sql<number>`(select count(*)::int from ${personGrants} where ${personGrants.personId} = ${persons.id} and ${personGrants.revokedAt} is null)`,
    })
    .from(persons)
    .leftJoin(personRoles, and(eq(personRoles.personId, persons.id), eq(personRoles.orgId, orgId), isNull(personRoles.revokedAt)))
    .where(where)
    .orderBy(asc(persons.displayName), asc(persons.id))
    .limit(LIST_PAGE_SIZE)
    .offset((page - 1) * LIST_PAGE_SIZE);
  return { rows: rows as PersonWithAccessRow[], total, page, pageSize: LIST_PAGE_SIZE, rolelessTotal: r?.n ?? 0 };
}

export interface ActingPersonRow {
  id: string;
  displayName: string;
  role: 'super_admin' | 'admin' | 'manager' | 'staff' | null;
}

/**
 * Everyone in the org who currently holds an active role: the pool the "acting as" and "charge to a person" pickers offer.
 * With `storeId`, only people with an open employment there (DEF-915) plus `alsoIds` (names a page must still resolve). With `personId`,
 * only that one person, so a server can ask the picker's own question about a single id instead of keeping a second definition of it.
 */
export async function listActingPersons(
  tx: Tx,
  orgId: string,
  opts: { storeId?: string; alsoIds?: readonly string[]; personId?: string } = {},
): Promise<ActingPersonRow[]> {
  const extra = opts.alsoIds ?? [];
  const employedHere = opts.storeId
    ? sql`exists (select 1 from ${employments} where ${employments.personId} = ${persons.id} and ${employments.storeId} = ${opts.storeId} and ${employments.endedOn} is null)`
    : undefined;
  const atStore = employedHere && (extra.length ? or(employedHere, inArray(persons.id, [...extra])) : employedHere);
  return tx
    .select({ id: persons.id, displayName: persons.displayName, role: personRoles.role })
    .from(persons)
    .innerJoin(personRoles, and(eq(personRoles.personId, persons.id), isNull(personRoles.revokedAt)))
    .where(and(eq(persons.orgId, orgId), eq(persons.accountStatus, 'active'), eq(persons.kind, 'person'), atStore, opts.personId ? eq(persons.id, opts.personId) : undefined))
    .orderBy(asc(persons.displayName));
}

export async function getPersonById(tx: Tx, orgId: string, id: string): Promise<PersonRow | undefined> {
  const [row] = await tx
    .select({
      id: persons.id,
      orgId: persons.orgId,
      displayName: persons.displayName,
      isActive: ACTIVE_NOW,
      accountStatus: persons.accountStatus,
      kind: persons.kind,
    })
    .from(persons)
    .where(and(eq(persons.id, id), eq(persons.orgId, orgId)))
    .limit(1);
  return row;
}

/**
 * Every word of the query against the display name and its parts, case-insensitive (T-438 N7, T-737 S2), org-scoped, ordered by name, default limit 20. Exists so the
 * hire flow can find "the same Maria who already works Lipa" rather than minting a duplicate
 * person — T-154 invariant 8 (one person, two stores, two employments) only works if the UI ever
 * offers the existing person back.
 */
/** The WHERE of the hire search (also what the EXPLAIN test plans). A blank query matches every person of the org. */
export function personsSearchWhere(orgId: string, query: string) {
  // T-737 S2: every word must be inside the display name OR the name parts "last first middle", in any order. The two expressions are exactly the ones
  // persons_display_name_trgm_idx and persons_full_name_trgm_idx (0340) are built on.
  const search = searchCondition(query, [sql`lower(${persons.displayName})`, sql`lower(coalesce(${persons.lastName}, '') || ' ' || coalesce(${persons.firstName}, '') || ' ' || coalesce(${persons.middleName}, ''))`]);
  // ⛔ T-304 — a terminal is not a candidate for "the same Maria who already works Lipa".
  return and(eq(persons.orgId, orgId), eq(persons.kind, 'person'), search);
}

export async function searchPersons(
  tx: Tx,
  input: {
    orgId: string;
    query: string;
    limit?: number;
  },
): Promise<PersonRow[]> {
  const limit = input.limit ?? 20;
  const rows = await tx
    .select({
      id: persons.id,
      orgId: persons.orgId,
      displayName: persons.displayName,
      isActive: ACTIVE_NOW,
      accountStatus: persons.accountStatus,
      kind: persons.kind,
    })
    .from(persons)
    .where(personsSearchWhere(input.orgId, input.query))
    .orderBy(asc(persons.displayName))
    .limit(limit);
  return rows;
}

/**
 * T-435: every employment (any status) of these persons, with its store's name. The hire search uses it to tell a hit at the
 * searcher's own stores from one who works only elsewhere (shown as name + branch only).
 */
export async function employmentStoresFor(
  tx: Tx,
  personIds: readonly string[],
): Promise<{ personId: string; storeId: string; storeName: string }[]> {
  if (personIds.length === 0) return [];
  const rows = (await tx.execute(sql`
    select e.person_id, e.store_id, s.name as store_name
    from employments e join stores s on s.id = e.store_id
    where e.person_id in (${sql.join(personIds.map((i) => sql`${i}`), sql`, `)})
    order by s.name`)) as unknown as Record<string, string>[];
  return rows.map((r) => ({ personId: String(r.person_id), storeId: String(r.store_id), storeName: String(r.store_name) }));
}

/**
 * T-434: the person's CURRENT signature file id (null = none). ⛔ The ONLY reader of `persons.signature_file_id`; no list,
 * roster or search select may add the column. Callers are the signature rule and the staff detail loader in
 * `@shareat/domain`, never a screen.
 */
export async function getSignatureFileId(tx: Tx, orgId: string, personId: string): Promise<string | null> {
  const [row] = await tx
    .select({ signatureFileId: persons.signatureFileId })
    .from(persons)
    .where(and(eq(persons.id, personId), eq(persons.orgId, orgId)))
    .limit(1);
  return row?.signatureFileId ?? null;
}

/** T-434: point the person at a new current signature (or null to remove). The old stored_files row is kept. */
export async function setSignatureFileId(tx: Tx, orgId: string, personId: string, fileId: string | null): Promise<void> {
  await tx
    .update(persons)
    .set({ signatureFileId: fileId, updatedAt: sql`now()` })
    .where(and(eq(persons.id, personId), eq(persons.orgId, orgId)));
}

/**
 * T-398 S7b: record a person's email as an identity (kind 'email'). Not verified: the person proves it by signing in.
 * `person_identities` has no org column; the unique index on (kind, lower(trim(value))) makes one email belong to one person system-wide.
 */
export async function insertEmailIdentity(tx: Tx, personId: string, email: string): Promise<void> {
  await tx.execute(sql`insert into person_identities (person_id, kind, value) values (${personId}, 'email', ${email.trim()})`);
}

/** T-759: the person's saved email identity, lower-cased and trimmed (undefined when none). */
export async function findEmailIdentity(tx: Tx, personId: string): Promise<string | undefined> {
  const rows = (await tx.execute(sql`
    select lower(btrim(value)) as value from person_identities where person_id = ${personId} and kind = 'email' order by created_at limit 1
  `)) as unknown as { value: string }[];
  return rows[0]?.value;
}

/**
 * ⭐ T-612: take the person's row `for no key update` and return its account status (undefined = no such person in this org). Every writer of the status
 * (activate, suspend, reinstate, hire, end) calls this FIRST, so they queue behind a sign-in that holds the row `for share` and behind each other.
 * Lock order everywhere: persons -> employments -> org advisory lock (`accessRepo.lockOrgAccess`).
 */
export async function lockAccountStatus(tx: Tx, orgId: string, personId: string): Promise<AccountStatus | undefined> {
  const [row] = (await tx.execute(sql`
    select account_status from persons where id = ${personId} and org_id = ${orgId} for no key update
  `)) as unknown as { account_status: AccountStatus }[];
  return row?.account_status;
}

/** ⭐ T-612: move the status from one of `from` to `to`. Returns false when the person was not in one of those states (a lost race, a wrong click). */
export async function setAccountStatus(tx: Tx, orgId: string, personId: string, from: readonly AccountStatus[], to: AccountStatus): Promise<boolean> {
  const rows = await tx
    .update(persons)
    .set({ accountStatus: to, updatedAt: sql`now()` })
    .where(and(eq(persons.id, personId), eq(persons.orgId, orgId), inArray(persons.accountStatus, [...from])))
    .returning({ id: persons.id });
  return rows.length > 0;
}

/**
 * T-694: the person (and their organisation) an email identity belongs to, or undefined. `person_identities` has no org column; one email belongs to one person system-wide.
 * The partner setup screen uses it to recognise a half-set-up company's people on a re-run.
 */
export async function findPersonByEmail(tx: Tx, email: string): Promise<{ personId: string; orgId: string } | undefined> {
  const rows = (await tx.execute(sql`
    select pi.person_id, p.org_id from person_identities pi join persons p on p.id = pi.person_id
    where pi.kind = 'email' and lower(btrim(pi.value)) = lower(btrim(${email})) limit 1
  `)) as unknown as { person_id: string; org_id: string }[];
  const r = rows[0];
  return r ? { personId: String(r.person_id), orgId: String(r.org_id) } : undefined;
}

/**
 * T-781 WO-13 — server-only reads for the super admin page (`/admin`).
 * Reuses existing readers only; a failing reader returns `null` (shown as "not available"), never 0.
 * Never returns keys, server commands, logs, or addresses.
 */
import { attendanceConfigRepo, personsRepo, posApprovalRequestRepo, positionDefaultsRepo, posV1Repo, posV2Repo, storesRepo } from '@shareat/db';
import { withOrgPrincipal } from '../expenses/lib';
import { GET as healthGet } from '../api/health/route';

export interface SuperAdminAttention {
  readonly peopleWithNoRole: number | null;
  readonly storesNoAccessDefaults: number | null;
  readonly storesNoAttendancePolicy: number | null;
  /** Matches WaitingApprovals on /pos-fixes (posApprovalRequestRepo.listPendingOfStore across active stores). */
  readonly approvalsWaiting: number | null;
  /** Matches SetAside on /pos-fixes (posV2Repo.listQuarantinedEvents across active stores). */
  readonly salesSetAside: number | null;
}

export interface SuperAdminSystem {
  readonly database: string;
  readonly version: string | null;
  readonly builtAt: string | null;
}

export interface SuperAdminStoreRow {
  readonly storeId: string;
  readonly code: string;
  readonly name: string;
  readonly mode: 'off' | 'test' | 'live';
  readonly v1LastDay: string | null;
}

export interface SuperAdminOverview {
  readonly attention: SuperAdminAttention;
  readonly system: SuperAdminSystem | null;
  readonly stores: SuperAdminStoreRow[] | null;
}

async function safe<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

export async function loadSuperAdminOverview(orgId: string): Promise<SuperAdminOverview> {
  const activeStores = await safe(() =>
    withOrgPrincipal(orgId, async (tx) => (await storesRepo.listForOrg(tx, orgId)).filter((s) => s.isActive)),
  );

  const [peopleWithNoRole, storesNoAccessDefaults, storesNoAttendancePolicy, approvalsWaiting, salesSetAside, system, stores] = await Promise.all([
    safe(() => withOrgPrincipal(orgId, async (tx) => (await personsRepo.listWithAccessPage(tx, orgId, { page: 1 })).rolelessTotal)),
    safe(async () => {
      if (!activeStores) throw new Error('stores unavailable');
      return withOrgPrincipal(orgId, async (tx) => {
        let missing = 0;
        for (const s of activeStores) {
          if (!(await positionDefaultsRepo.anyDefaultAtStore(tx, s.id))) missing += 1;
        }
        return missing;
      });
    }),
    safe(async () => {
      if (!activeStores) throw new Error('stores unavailable');
      return withOrgPrincipal(orgId, async (tx) => {
        let missing = 0;
        for (const s of activeStores) {
          if (!(await attendanceConfigRepo.findLive(tx, s.id))) missing += 1;
        }
        return missing;
      });
    }),
    safe(async () => {
      if (!activeStores) throw new Error('stores unavailable');
      return withOrgPrincipal(orgId, async (tx) => {
        let count = 0;
        for (const s of activeStores) {
          count += (await posApprovalRequestRepo.listPendingOfStore(tx, orgId, s.id)).length;
        }
        return count;
      });
    }),
    safe(async () => {
      if (!activeStores) throw new Error('stores unavailable');
      return withOrgPrincipal(orgId, async (tx) => {
        let count = 0;
        for (const s of activeStores) {
          count += (await posV2Repo.listQuarantinedEvents(tx, orgId, s.id)).length;
        }
        return count;
      });
    }),
    safe(async (): Promise<SuperAdminSystem> => {
      const res = await healthGet();
      const body = (await res.json()) as {
        database?: unknown;
        revision?: { sha?: unknown; builtAt?: unknown };
      };
      return {
        database: typeof body.database === 'string' ? body.database : 'unknown',
        version: typeof body.revision?.sha === 'string' ? body.revision.sha : null,
        builtAt: typeof body.revision?.builtAt === 'string' ? body.revision.builtAt : null,
      };
    }),
    safe(async (): Promise<SuperAdminStoreRow[]> => {
      if (!activeStores) throw new Error('stores unavailable');
      return withOrgPrincipal(orgId, async (tx) => {
        const links = await posV1Repo.listLinks(tx, orgId);
        const lastDayByStore = new Map<string, string | null>();
        for (const l of links) {
          if (!l.unlinkedAt) lastDayByStore.set(l.storeId, l.v1LastDay ?? null);
        }
        const out: SuperAdminStoreRow[] = [];
        for (const s of activeStores) {
          const pos = await posV2Repo.getPosStore(tx, orgId, s.id);
          out.push({
            storeId: s.id,
            code: s.code,
            name: s.name,
            mode: pos?.mode ?? 'off',
            v1LastDay: lastDayByStore.get(s.id) ?? null,
          });
        }
        return out;
      });
    }),
  ]);

  return {
    attention: {
      peopleWithNoRole,
      storesNoAccessDefaults,
      storesNoAttendancePolicy,
      approvalsWaiting,
      salesSetAside,
    },
    system,
    stores,
  };
}

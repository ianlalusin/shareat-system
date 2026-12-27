import { requirePageAccess } from '../../lib/page-access';
import { Page } from '@/components/shell/Page';
import { Badge, Table, Td, Th } from '@/components/ui';
import { loadSuperAdminOverview } from './lib';

export const metadata = { title: 'Super admin — Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * T-781 WO-13 — one read-only super admin overview page (`/admin`).
 * Gated by `ROUTE_CAPABILITY['/admin'] = 'cross_org_access'` (super admin only).
 * Every tool link stays a literal `href="..."` so `nav-route-reachability.test.ts` sees it.
 */
function countCell(value: number | null) {
  return value === null ? (
    <span className="text-neutral-500 dark:text-neutral-400">not available</span>
  ) : (
    <span className="font-mono tabular-nums">{value}</span>
  );
}

function modeBadge(mode: 'off' | 'test' | 'live') {
  if (mode === 'live') return <Badge tone="success" label="live" />;
  if (mode === 'test') return <Badge tone="warning" label="test" />;
  return <Badge tone="closed" label="off" />;
}

export default async function SuperAdminPage() {
  const { actor, refusal } = await requirePageAccess('/admin');
  if (refusal) return refusal;

  const { attention, system, stores } = await loadSuperAdminOverview(actor.orgId);

  return (
    <Page
      density="table"
      title="Super admin"
      description="System health and admin tools for this company."
    >
      <div className="space-y-4">
        <section className="overflow-hidden rounded-lg border border-neutral-200 dark:border-neutral-800">
          <h2 className="border-b border-neutral-200 px-4 py-2 text-base font-semibold dark:border-neutral-800">
            Needs attention
          </h2>
          <Table aria-label="Needs attention">
            <thead>
              <tr>
                <Th>Check</Th>
                <Th align="right">Count</Th>
                <Th>Page</Th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <Td>People with no role</Td>
                <Td align="right">{countCell(attention.peopleWithNoRole)}</Td>
                <Td>
                  <a href="/admin/users" className="underline underline-offset-2">
                    Users
                  </a>
                </Td>
              </tr>
              <tr>
                <Td>Stores with no access defaults</Td>
                <Td align="right">{countCell(attention.storesNoAccessDefaults)}</Td>
                <Td>
                  <a href="/admin/access-defaults" className="underline underline-offset-2">
                    Access defaults
                  </a>
                </Td>
              </tr>
              <tr>
                <Td>Stores with no attendance policy</Td>
                <Td align="right">{countCell(attention.storesNoAttendancePolicy)}</Td>
                <Td>
                  <a href="/settings/attendance" className="underline underline-offset-2">
                    Attendance policy
                  </a>
                </Td>
              </tr>
              <tr>
                <Td>Sales set aside for a manager</Td>
                <Td align="right">{countCell(attention.salesSetAside)}</Td>
                <Td>
                  <a href="/pos-fixes" className="underline underline-offset-2">
                    POS fixes
                  </a>
                </Td>
              </tr>
            </tbody>
          </Table>
        </section>

        <section className="overflow-hidden rounded-lg border border-neutral-200 dark:border-neutral-800">
          <h2 className="border-b border-neutral-200 px-4 py-2 text-base font-semibold dark:border-neutral-800">
            System
          </h2>
          <div className="space-y-4 p-4">
            <Table aria-label="System health">
              <thead>
                <tr>
                  <Th>Live version</Th>
                  <Th>Build time</Th>
                  <Th>Database</Th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <Td>{system?.version ?? 'not available'}</Td>
                  <Td>{system?.builtAt ?? 'not available'}</Td>
                  <Td>
                    {system ? (
                      <Badge tone={system.database === 'reachable' ? 'success' : 'danger'} label={system.database} />
                    ) : (
                      'not available'
                    )}
                  </Td>
                </tr>
              </tbody>
            </Table>

            <Table aria-label="Stores status">
              <thead>
                <tr>
                  <Th>Store</Th>
                  <Th>Mode</Th>
                  <Th>Last day on v1</Th>
                </tr>
              </thead>
              <tbody>
                {stores === null ? (
                  <tr>
                    <Td colSpan={3} className="text-neutral-500 dark:text-neutral-400">
                      not available
                    </Td>
                  </tr>
                ) : stores.length === 0 ? (
                  <tr>
                    <Td colSpan={3} className="text-neutral-500 dark:text-neutral-400">
                      No active stores
                    </Td>
                  </tr>
                ) : (
                  stores.map((s) => (
                    <tr key={s.storeId}>
                      <Td>
                        <a href={`/admin/stores/${s.storeId}`} className="underline underline-offset-2">
                          {s.name}
                        </a>
                      </Td>
                      <Td>{modeBadge(s.mode)}</Td>
                      <Td>{s.v1LastDay ?? '—'}</Td>
                    </tr>
                  ))
                )}
              </tbody>
            </Table>
          </div>
        </section>

        <section className="overflow-hidden rounded-lg border border-neutral-200 dark:border-neutral-800">
          <h2 className="border-b border-neutral-200 px-4 py-2 text-base font-semibold dark:border-neutral-800">
            Tools
          </h2>
          <Table aria-label="Admin tools">
            <thead>
              <tr>
                <Th>Tool</Th>
                <Th>What it opens</Th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <Td><a href="/admin/users" className="underline underline-offset-2">Users</a></Td>
                <Td>Roles, store scope and extra rights.</Td>
              </tr>
              <tr>
                <Td><a href="/admin/access-defaults" className="underline underline-offset-2">Access defaults</a></Td>
                <Td>Default permissions per position and store.</Td>
              </tr>
              <tr>
                <Td><a href="/admin/stores" className="underline underline-offset-2">Stores</a></Td>
                <Td>Store setup, POS mode and readiness checks.</Td>
              </tr>
              <tr>
                <Td><a href="/admin/pos-tablets" className="underline underline-offset-2">POS tablets</a></Td>
                <Td>POS terminal links, tills, discounts and charges.</Td>
              </tr>
              <tr>
                <Td><a href="/settings/tablets" className="underline underline-offset-2">Tablets</a></Td>
                <Td>Paired tablets and PIN sign-in status.</Td>
              </tr>
              <tr>
                <Td><a href="/settings/business-rules" className="underline underline-offset-2">Business rules</a></Td>
                <Td>Org-wide numeric rules and tolerances.</Td>
              </tr>
              <tr>
                <Td><a href="/settings/organization" className="underline underline-offset-2">Organization</a></Td>
                <Td>Registered name, TIN and tax type.</Td>
              </tr>
              <tr>
                <Td><a href="/settings/pages" className="underline underline-offset-2">Staff pages</a></Td>
                <Td>Turn specific pages on or off for non-admin staff.</Td>
              </tr>
              <tr>
                <Td><a href="/settings/ai-hub" className="underline underline-offset-2">AI hub</a></Td>
                <Td>Provider keys, models, spending cap and switches.</Td>
              </tr>
              <tr>
                <Td><a href="/replay" className="underline underline-offset-2">Replay</a></Td>
                <Td>Compare v1 days against v2 calculations.</Td>
              </tr>
            </tbody>
          </Table>
        </section>
      </div>
    </Page>
  );
}

import { requirePageAccess } from '../../lib/page-access';
import { Page } from '@/components/shell/Page';
import { Badge, EmptyRow, LinkRow, RowLink, Table, Td, Th } from '@/components/ui';
import { loadSuperAdminOverview } from './lib';

export const metadata = { title: 'Super admin — Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * T-781 WO-13 — one read-only super admin overview page (`/admin`).
 * Gated by `EXACT_ROUTE_CAPABILITY['/admin'] = 'cross_org_access'` (super admin only).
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
              <LinkRow>
                <Td>
                  <RowLink href="/admin/users">People with no role</RowLink>
                </Td>
                <Td align="right">{countCell(attention.peopleWithNoRole)}</Td>
                <Td>Users</Td>
              </LinkRow>
              <LinkRow>
                <Td>
                  <RowLink href="/admin/access-defaults">Stores with no access defaults</RowLink>
                </Td>
                <Td align="right">{countCell(attention.storesNoAccessDefaults)}</Td>
                <Td>Access defaults</Td>
              </LinkRow>
              <LinkRow>
                <Td>
                  <RowLink href="/settings/attendance">Stores with no attendance policy</RowLink>
                </Td>
                <Td align="right">{countCell(attention.storesNoAttendancePolicy)}</Td>
                <Td>Attendance policy</Td>
              </LinkRow>
              <LinkRow>
                <Td>
                  <RowLink href="/pos-fixes">POS approvals waiting for a manager</RowLink>
                </Td>
                <Td align="right">{countCell(attention.approvalsWaiting)}</Td>
                <Td>POS fixes</Td>
              </LinkRow>
              <LinkRow>
                <Td>
                  <RowLink href="/pos-fixes">POS sales set aside for a manager</RowLink>
                </Td>
                <Td align="right">{countCell(attention.salesSetAside)}</Td>
                <Td>POS fixes</Td>
              </LinkRow>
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
                  <EmptyRow colSpan={3}>not available</EmptyRow>
                ) : stores.length === 0 ? (
                  <EmptyRow colSpan={3}>No active stores</EmptyRow>
                ) : (
                  stores.map((s) => (
                    <LinkRow key={s.storeId}>
                      <Td>
                        <RowLink href={`/admin/stores/${s.storeId}`}>{s.name}</RowLink>
                      </Td>
                      <Td>{modeBadge(s.mode)}</Td>
                      <Td>{s.v1LastDay ?? '—'}</Td>
                    </LinkRow>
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
              <LinkRow>
                <Td><RowLink href="/admin/users">Users</RowLink></Td>
                <Td>Roles, store scope and extra rights.</Td>
              </LinkRow>
              <LinkRow>
                <Td><RowLink href="/admin/access-defaults">Access defaults</RowLink></Td>
                <Td>Default permissions per position and store.</Td>
              </LinkRow>
              <LinkRow>
                <Td><RowLink href="/admin/stores">Stores</RowLink></Td>
                <Td>Store setup, POS mode and readiness checks.</Td>
              </LinkRow>
              <LinkRow>
                <Td><RowLink href="/admin/pos-tablets">POS tablets</RowLink></Td>
                <Td>POS terminal links, tills, discounts and charges.</Td>
              </LinkRow>
              <LinkRow>
                <Td><RowLink href="/settings/tablets">Tablets</RowLink></Td>
                <Td>Paired tablets and PIN sign-in status.</Td>
              </LinkRow>
              <LinkRow>
                <Td><RowLink href="/settings/business-rules">Business rules</RowLink></Td>
                <Td>Org-wide numeric rules and tolerances.</Td>
              </LinkRow>
              <LinkRow>
                <Td><RowLink href="/settings/organization">Organization</RowLink></Td>
                <Td>Registered name, TIN and tax type.</Td>
              </LinkRow>
              <LinkRow>
                <Td><RowLink href="/settings/pages">Staff pages</RowLink></Td>
                <Td>Turn specific pages on or off for non-admin staff.</Td>
              </LinkRow>
              <LinkRow>
                <Td><RowLink href="/settings/ai-hub">AI hub</RowLink></Td>
                <Td>Provider keys, models, spending cap and switches.</Td>
              </LinkRow>
              <LinkRow>
                <Td><RowLink href="/replay">Replay</RowLink></Td>
                <Td>Compare v1 days against v2 calculations.</Td>
              </LinkRow>
            </tbody>
          </Table>
        </section>
      </div>
    </Page>
  );
}

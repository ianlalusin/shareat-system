import Link from 'next/link';
import { checklistsRepo, employmentRepo } from '@shareat/db';
import { NAV_LINK } from '@/components/action-link';
import { Page, PageHeader } from '@/components/shell/Page';
import { storePageScope } from '../../../lib/store-scope';
import { withOrgPrincipal } from '../../expenses/lib';
import { ChecklistEditor } from './ChecklistEditor';

export const metadata = { title: 'Checklist settings — Shareat System' };
export const dynamic = 'force-dynamic';

export default async function ChecklistSettingsPage({ searchParams }: { searchParams: Promise<{ store?: string }> }) {
  const sp = await searchParams;
  const scope = await storePageScope('/settings/checklists', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores, storeId } = scope;

  const data = await withOrgPrincipal(actor.orgId, async (tx) => {
    const templates = await checklistsRepo.listTemplatesForStore(tx, actor.orgId, storeId);
    const items = await checklistsRepo.listTemplateItemsForTemplates(tx, actor.orgId, templates.map((t) => t.id), { activeOnly: true });
    const positions = await employmentRepo.listPositions(tx, actor.orgId, storeId);
    return { templates, items, positions };
  });
  const positionName = new Map(data.positions.map((p) => [p.id, p.name]));

  return (
    <Page density="table">
      <PageHeader
        title="Checklist settings"
        description={stores.find((s) => s.id === storeId)?.name}
        actions={<Link href={`/checklists?store=${storeId}`} className={NAV_LINK}>Today</Link>}
      />
      <ChecklistEditor
        storeId={storeId}
        personId={actor.personId}
        positions={data.positions.map((p) => ({ id: p.id, name: p.name }))}
        lists={data.templates.map((t) => ({
          id: t.id,
          name: t.name,
          shift: t.shift,
          positionId: t.positionId,
          position: t.positionId === null ? 'Anyone' : (positionName.get(t.positionId) ?? 'Unknown position'),
          isActive: t.isActive,
          version: String(t.updatedAt.getTime()),
          items: data.items.filter((i) => i.templateId === t.id).map((i) => ({ id: i.id, text: i.text, needsPhoto: i.needsPhoto })),
        }))}
      />
    </Page>
  );
}

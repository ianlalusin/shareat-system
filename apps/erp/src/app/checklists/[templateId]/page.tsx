import Link from 'next/link';
import { notFound } from 'next/navigation';
import { formatBusinessDateTime, formatBusinessDayLong } from '@shareat/core/datetime';
import { Page, PageHeader } from '@/components/shell/Page';
import { Badge, Banner } from '@/components/ui';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { canAct } from '@/lib/action-access';
import { personName } from '@/lib/person-name';
import { storePageScope } from '../../../lib/store-scope';
import { withOrgPrincipal } from '../../expenses/lib';
import { FillForm } from '../FillForm';
import { ReviewForm } from '../ReviewForm';
import { dateWindow, loadDay, peopleByIds, readDate } from '../lib';
import { panelFor, SHIFT_LABEL, stateOf } from '../view';

export const metadata = { title: 'Checklist — Shareat System' };
export const dynamic = 'force-dynamic';

export default async function ChecklistRecordPage({
  params,
  searchParams,
}: {
  params: Promise<{ templateId: string }>;
  searchParams: Promise<{ store?: string; date?: string }>;
}) {
  const { templateId } = await params;
  const sp = await searchParams;
  const scope = await storePageScope('/checklists', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, storeId } = scope;
  const date = readDate(sp.date);

  const data = await withOrgPrincipal(actor.orgId, async (tx) => {
    const day = await loadDay(tx, actor, storeId, date);
    const template = day.templates.find((t) => t.id === templateId);
    const due = day.result.due.find((d) => d.template.id === templateId);
    const sent = day.reports.find((r) => r.report.templateId === templateId) ?? null;
    if (!template || (!due && !sent)) return null;
    const people = await peopleByIds(tx, sent ? [sent.report.submittedBy, ...(sent.report.decidedBy ? [sent.report.decidedBy] : [])] : []);
    return {
      template,
      templateItems: due?.templateItems ?? [],
      sent,
      people,
      position: day.positions.find((p) => p.id === template.positionId)?.name,
      open: await dateWindow(tx, actor.orgId, date),
      canSend: await canAct(tx, actor, sent ? 'checklists/actions.ts:resubmitChecklistAction' : 'checklists/actions.ts:submitChecklistAction', storeId),
      canReview:
        (await canAct(tx, actor, 'checklists/actions.ts:acceptChecklistAction', storeId)) &&
        (await canAct(tx, actor, 'checklists/actions.ts:sendBackChecklistAction', storeId)),
    };
  });
  if (!data) notFound();

  const { template, sent, people } = data;
  const report = sent?.report ?? null;
  const state = stateOf(report?.status ?? null);
  const panel = panelFor({ status: report?.status ?? null, canSend: data.canSend, canReview: data.canReview, dayOpen: data.open.ok });
  const items = sent?.items ?? [];
  const draftBase = `checklist:${actor.personId}`;
  const when = (at: Date) => formatBusinessDateTime(at, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <Page view="detail" sectioned density="table">
      <PageHeader
        title={template.name}
        crumb={
          <Link data-screen-return href={`/checklists?store=${storeId}&date=${date}`} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
            Checklists
          </Link>
        }
      />
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <Badge tone={state.tone} label={state.label} />
          {SHIFT_LABEL[template.shift]} · {data.position ?? 'Anyone'} · {formatBusinessDayLong(date)}
        </p>
        {report ? (
          <p className="text-sm text-muted">
            Sent by {personName(people, report.submittedBy)}, {when(report.submittedAt)}
            {report.status === 'accepted' && report.decidedAt ? `. Accepted by ${personName(people, report.decidedBy)}, ${when(report.decidedAt)}` : ''}
          </p>
        ) : null}
      </div>

      {report?.status === 'sent_back' && report.managerNote ? (
        <Banner tone="warning">
          <p className="text-sm">
            {personName(people, report.decidedBy)}: {report.managerNote}
          </p>
        </Banner>
      ) : null}

      {!report && !data.open.ok ? (
        <Banner tone="warning">
          <p className="text-sm">{data.open.message}</p>
        </Banner>
      ) : null}

      {panel === 'fill' ? (
        <FillForm
          draftKey={`${draftBase}:new:${template.id}:${date}`}
          storeId={storeId}
          target={{ kind: 'new', templateId: template.id, businessDate: date }}
          items={data.templateItems.map((i) => ({ id: i.id, text: i.text, needsPhoto: i.needsPhoto, done: false, fileId: null }))}
        />
      ) : null}

      {panel === 'fix' && report ? (
        <FillForm
          draftKey={`${draftBase}:fix:${report.id}:${report.decidedAt?.getTime() ?? 0}`}
          storeId={storeId}
          target={{ kind: 'fix', reportId: report.id }}
          items={items.filter((i) => i.sentBack).map((i) => ({ id: i.id, text: i.text, needsPhoto: i.needsPhoto, done: i.done, fileId: i.fileId }))}
        />
      ) : null}

      {panel === 'review' && report ? (
        <ReviewForm
          draftKey={`${draftBase}:review:${report.id}:${report.submittedAt.getTime()}`}
          storeId={storeId}
          reportId={report.id}
          ownWork={report.submittedBy === actor.personId || items.some((i) => i.answeredBy === actor.personId)}
          items={items.map((i) => ({ id: i.id, text: i.text, done: i.done, fileId: i.fileId }))}
        />
      ) : null}

      {panel === 'read' || panel === 'fix' ? (
        <ReadItems
          items={
            report
              ? items.filter((i) => panel === 'read' || !i.sentBack)
              : data.templateItems.map((i) => ({ id: i.id, text: i.text, done: null, sentBack: false, fileId: null }))
          }
        />
      ) : null}
    </Page>
  );
}

function ReadItems({ items }: { items: ReadonlyArray<{ id: string; text: string; done: boolean | null; sentBack: boolean; fileId: string | null }> }) {
  if (items.length === 0) return null;
  return (
    <ul className="divide-y divide-surface-border rounded-[20px] border border-surface-border bg-surface">
      {items.map((item) => (
        <li key={item.id} className="flex min-h-11 items-center gap-4 px-4 py-2">
          <p className="min-w-0 flex-1 break-words text-sm text-ink">{item.text}</p>
          {item.sentBack ? <Badge tone="warning" label="Sent back" /> : null}
          {item.done === null ? null : <Badge tone={item.done ? 'success' : 'danger'} label={item.done ? 'Done' : 'Not done'} />}
          {item.fileId ? <PhotoThumb purpose="checklist_photo" label={`Photo of ${item.text}`} existing={{ fileId: item.fileId, kind: 'image' }} /> : null}
        </li>
      ))}
    </ul>
  );
}

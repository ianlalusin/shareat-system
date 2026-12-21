import { listDocumentKinds, listDocumentTemplateVersions, listDocumentTemplates, FIELD_DEFS, type TemplateListItem } from '@shareat/domain';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { requirePageAccess } from '../../../lib/page-access';
import { withFlash } from '../../../lib/flash';
import { withOrgPrincipal } from '../lib';
import { typedFor } from '../../../lib/keep-typing';
import { DOCUMENT_KIND_EDIT } from './typed-forms';
import { createKindAction, renameKindAction, retireTemplateAction, setKindStatusAction } from './actions';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Page } from '@/components/shell/Page';
import { DOCUMENT_KIND_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm, EditableRecord } from '@/components/forms';
import { Badge, ConfirmDestructive, EmptyState, Field, FlashBanner, Input, LinkRow, RowAction, RowLink, Table, Td, Th, SignalTip } from '@/components/ui';

export const metadata = { title: 'Document templates — Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * `/documents/templates`. T-584 S2, T-637.
 *
 * The library: every template with its kind and version, a link to the editor, and the list of document KINDS (Certificate of employment, Memo, Explanation letter ...) that the
 * administrator edits here: add, rename, retire. Writing a template happens in the editor (`/documents/templates/new` and `/documents/templates/[id]`). Admin only (`manage_document_templates`).
 */
export default async function DocumentTemplatesPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/documents/templates');
  if (refusal) return refusal;

  const { templates, history, kinds } = await withOrgPrincipal(actor.orgId, async (tx) => {
    const kinds = await listDocumentKinds(tx, actor);
    const templates = await listDocumentTemplates(tx, actor);
    const history = new Map<string, Awaited<ReturnType<typeof listDocumentTemplateVersions>>>();
    for (const t of templates) if (t.latest.versionNo > 1) history.set(t.id, await listDocumentTemplateVersions(tx, actor, t.id));
    return { templates, history, kinds };
  });
  const active = templates.filter((t) => !t.retired);
  const retired = templates.filter((t) => t.retired);

  return (
    <Page
      density="table"
      className="space-y-8"
      title="Document templates"
      description={
        <>
          The standard wording and page for each kind of document. Fields like the employee&apos;s name are filled in when a document is issued; type {'{{'} in the editor to insert one. Each save is a
          new version. Documents already issued keep the wording they were written from.
        </>
      }
      actions={
        <a href="/documents/templates/new" className="inline-flex min-h-11 items-center rounded-full bg-brand px-4 py-2 text-sm font-semibold text-white">
          + New template
        </a>
      }
    >
      <FlashBanner flash={sp} />

      {active.length === 0 ? (
        <EmptyState illustration="magnifier" title="No templates yet" body="Press New template to write the first one. Nothing is pre-filled: the wording is yours." />
      ) : (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Templates</h2>
          <Table label="Document templates">
            <thead>
              <tr>
                <Th>Template</Th>
                <Th>Kind</Th>
                <Th>Version</Th>
                <Th>Saved</Th>
                <Th>Actions</Th>
              </tr>
            </thead>
            {active.map((t) => (
              <TemplateRows key={t.id} template={t} versions={history.get(t.id)} />
            ))}
          </Table>
        </section>
      )}

      {retired.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Retired</h2>
          <p className="text-sm text-muted">Not offered for new documents. Documents already issued from them are untouched.</p>
          <Table label="Retired templates">
            <thead>
              <tr>
                <Th>Template</Th>
                <Th>Kind</Th>
                <Th>Version</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {retired.map((t) => (
                <tr key={t.id}>
                  <Td className="font-medium">{t.name}</Td>
                  <Td className="text-muted">{t.kindName}</Td>
                  <Td className="tabular-nums text-muted">Version {t.latest.versionNo}</Td>
                  <Td>
                    <Badge tone="closed" label="Retired" />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </section>
      )}

      <section className="space-y-4" aria-labelledby="kinds-h">
        <div className="flex items-center">
          <h2 id="kinds-h" className="text-lg font-semibold">
          Document kinds
        </h2>
          <SignalTip kind="help" label="Document kinds">
          The kinds you can pick for a template, and filter the register by. Add your own, for example Warning letter. A kind cannot be retired while a template that is in use has it; documents already
          issued keep the name they were issued with.
        </SignalTip>
        </div>
        <div className="space-y-2">
          {kinds.map((k) => (
            <div key={k.id} className="flex flex-wrap items-center gap-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
              <span className="min-w-0 flex-1 font-medium">{k.name}</span>
              {!k.active && <Badge tone="closed" label="Retired" />}
              <EditableRecord
                action={renameKindAction}
                label={k.name}
                hidden={{ kindId: k.id }}
                rules={DOCUMENT_KIND_RULES}
                typed={typedFor(sp, DOCUMENT_KIND_EDIT, k.id, actor.personId)}
                extra={
                  <form action={setKindStatusAction}>
                    <input type="hidden" name="kindId" value={k.id} />
                    <input type="hidden" name="status" value={k.active ? 'retired' : 'active'} />
                    {k.active ? (
                      <ConfirmDestructive
                        tier="confirm"
                        quiet
                        label="Retire kind"
                        consequence="It is not offered for new templates. Documents already issued keep the name they were issued with. You can bring it back later."
                      />
                    ) : (
                      <SubmitButton variant="secondary" icon={null}>
                        Restore
                      </SubmitButton>
                    )}
                  </form>
                }
              >
                <Field label="Kind name" rule={DOCUMENT_KIND_RULES.name}>
                  <Input {...nativeAttrs(DOCUMENT_KIND_RULES.name)} defaultValue={k.name} className="w-full" />
                </Field>
              </EditableRecord>
            </div>
          ))}
        </div>
        <CheckedForm rules={DOCUMENT_KIND_RULES} action={createKindAction} className="flex flex-wrap items-end gap-2">
          <Field label="A new kind" rule={DOCUMENT_KIND_RULES.name}>
            <Input {...nativeAttrs(DOCUMENT_KIND_RULES.name)} placeholder="Warning letter" className="w-full" />
          </Field>
          <SubmitButton variant="secondary">
            Save
          </SubmitButton>
        </CheckedForm>
      </section>

      <details className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
        <summary className="inline-flex min-h-8 cursor-pointer items-center font-medium">Fields you can use in the wording</summary>
        <dl className="mt-4 grid gap-x-4 gap-y-1 sm:grid-cols-2">
          {FIELD_DEFS.map((f) => (
            <div key={f.name} className="flex flex-wrap gap-x-2">
              <dt className="font-medium">{f.label}</dt>
              <dd className="text-muted">e.g. {f.sample}</dd>
            </div>
          ))}
        </dl>
      </details>
    </Page>
  );
}

function TemplateRows({ template, versions }: { template: TemplateListItem; versions: Awaited<ReturnType<typeof listDocumentTemplateVersions>> | undefined }) {
  const older = (versions ?? []).filter((v) => v.versionNo !== template.latest.versionNo);
  return (
    <tbody>
      <LinkRow>
        <Td className="font-medium">{template.name}</Td>
        <Td className="text-muted">{template.kindName}</Td>
        <Td>
          <Badge tone="info" label={`Version ${template.latest.versionNo}`} />
        </Td>
        <Td className="text-muted">
          {formatBusinessDateTime(template.latest.createdAt, { dateStyle: 'medium' })} by {template.latest.createdByName}
        </Td>
        <Td>
          <div className="flex flex-wrap items-center gap-4">
            <RowLink href={`/documents/templates/${template.id}`}>Edit and preview</RowLink>
            <RowAction>
              <form action={retireTemplateAction}>
                <input type="hidden" name="templateId" value={template.id} />
                <SubmitButton variant="secondary">Retire</SubmitButton>
              </form>
            </RowAction>
          </div>
        </Td>
      </LinkRow>
      {older.length > 0 && (
        <tr>
          <Td colSpan={5} className="!border-t-0 !pt-0">
            <details className="text-sm">
              <summary className="inline-flex min-h-8 cursor-pointer items-center text-neutral-600 dark:text-neutral-400">Earlier versions ({older.length})</summary>
              <ul className="mt-2 space-y-2">
                {older.map((v) => (
                  <li key={v.id}>
                    <p className="font-medium">
                      Version {v.versionNo} <span className="font-normal text-muted">· {formatBusinessDateTime(v.createdAt, { dateStyle: 'medium' })} · {v.createdByName}</span>
                    </p>
                    <pre className="mt-1 whitespace-pre-wrap rounded-md bg-canvas p-4 font-mono text-xs">{v.body}</pre>
                  </li>
                ))}
              </ul>
            </details>
          </Td>
        </tr>
      )}
    </tbody>
  );
}

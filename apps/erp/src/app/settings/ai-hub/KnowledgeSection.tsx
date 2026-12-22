import Link from 'next/link';
import { KNOWLEDGE_AUDIENCE_LABEL, KNOWLEDGE_AUDIENCE_LIST, type KnowledgeView } from '@shareat/domain';
import { KNOWLEDGE_RETIRE_RULES, KNOWLEDGE_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { NAV_LINK } from '@/components/action-link';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, ConfirmDestructive, Field, FormGrid, Input, Select, SignalTip, Table, Td, Textarea, Th } from '@/components/ui';
import { approveKnowledgeAction, retireKnowledgeAction, saveKnowledgeAction } from './actions';

const when = (d: Date): string => formatBusinessDateTime(d, { dateStyle: 'medium' });
const STATUS = { draft: <Badge tone="warning" label="Draft" />, approved: <Badge tone="success" label="Approved" />, retired: <Badge tone="closed" label="Retired" /> } as const;
const SHORT: Record<string, string> = { everyone: 'Everyone', manager: 'Managers', owner: 'Owner only' };

/** Opens one row in the form below by its id (a GET form, so the row has no link of its own and the text is never in an address). */
function OpenForm({ id, word }: { id: string; word: string }) {
  return (
    <form method="get" action="/settings/ai-hub">
      <input type="hidden" name="knowledge" value={id} />
      <SubmitButton variant="secondary" icon={null} pendingLabel="Opening…">
        {word}
      </SubmitButton>
    </form>
  );
}

/**
 * T-752: Settings > AI hub > Knowledge. A table of the private documents (title, audience, status, size, who approved and when) and one form. ⛔ The table never holds a text; the form holds one only when
 * a row was opened (`?knowledge=<id>`), and the text is never in an address or a message. Save makes a DRAFT, which Ask ERP cannot read until Approve. An approved document is never edited: Replace
 * opens the form filled in and saves a new draft that retires the old one when approved.
 */
export function KnowledgeSection({ view, opened }: { view: KnowledgeView; opened: string | null }) {
  const open = view.open;
  const adding = opened === 'new';
  const showForm = adding || open !== null;
  const replacing = open !== null && open.status === 'approved';
  return (
    <section id="knowledge" className="space-y-4" aria-labelledby="knowledge-h">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center">
          <h2 id="knowledge-h" className="text-lg font-semibold">
            Knowledge
          </h2>
          <SignalTip kind="help" label="Knowledge">Company documents Ask ERP may answer from, such as a manual. Each is read only to the people its audience names, and only after you approve it. The text stays in the database and is never put in the code.</SignalTip>
        </div>
        {!showForm && (
          <Link href="/settings/ai-hub?knowledge=new#knowledge" className={NAV_LINK}>
            Add
          </Link>
        )}
      </div>
      {view.documents.length === 0 ? (
        <p className="text-sm text-muted">No documents yet.</p>
      ) : (
        <Table label="Knowledge documents" card={{ title: 'Document', subtitle: 'Audience', keys: ['Status', 'Characters'] }}>
          <thead>
            <tr>
              <Th>Document</Th>
              <Th>Audience</Th>
              <Th>Status</Th>
              <Th numeric>Characters</Th>
              <Th>Approved</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {view.documents.map((d) => (
              <tr key={d.id}>
                <Td>{d.title}</Td>
                <Td>{SHORT[d.audience]}</Td>
                <Td>{STATUS[d.status]}</Td>
                <Td className="text-right tabular-nums">{d.chars.toLocaleString('en-US')}</Td>
                <Td>{d.approvedByName && d.approvedAt ? `${d.approvedByName}, ${when(d.approvedAt)}` : '—'}</Td>
                <Td className="text-right whitespace-nowrap">
                  <div data-card-ignore className="flex flex-wrap items-center justify-end gap-2">
                    {d.status === 'draft' && (
                      <>
                        <OpenForm id={d.id} word="Edit" />
                        <form action={approveKnowledgeAction}>
                          <input type="hidden" name="id" value={d.id} />
                          <SubmitButton variant="secondary" icon={null} pendingLabel="Approving…">
                            Approve
                          </SubmitButton>
                        </form>
                      </>
                    )}
                    {d.status === 'approved' && (
                      <>
                        <OpenForm id={d.id} word="Replace" />
                        <form action={retireKnowledgeAction}>
                          <input type="hidden" name="id" value={d.id} />
                          <ConfirmDestructive
                            tier="confirm"
                            quiet
                            label="Retire"
                            consequence="Ask ERP stops reading this document to anyone. The record stays, and the text is kept in the database."
                            reason={{ rule: KNOWLEDGE_RETIRE_RULES.reason, label: 'Reason' }}
                          />
                        </form>
                      </>
                    )}
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {showForm && (
        <CheckedForm rules={KNOWLEDGE_RULES} action={saveKnowledgeAction} quietSummary className="space-y-4" autoComplete="off">
          {open && open.status === 'draft' && <input type="hidden" name="id" value={open.id} />}
          {replacing && open && <input type="hidden" name="replacesId" value={open.id} />}
          <h3 className="text-base font-medium">{replacing ? 'Replace this document' : open ? 'Edit this draft' : 'Add a document'}</h3>
          <p className="text-sm text-muted">Do not paste personal data (names with pay, ID numbers, phone numbers).</p>
          <FormGrid className="text-sm">
            <Field label="Title" rule={KNOWLEDGE_RULES.title}>
              <Input {...nativeAttrs(KNOWLEDGE_RULES.title)} defaultValue={open?.title ?? ''} autoComplete="off" className="w-full" />
            </Field>
            <Field label="Who may be answered from it">
              <Select name="audience" defaultValue={open?.audience ?? 'manager'} className="w-full" aria-label="Who may be answered from it">
                {KNOWLEDGE_AUDIENCE_LIST.map((a) => (
                  <option key={a} value={a}>
                    {KNOWLEDGE_AUDIENCE_LABEL[a]}
                  </option>
                ))}
              </Select>
            </Field>
          </FormGrid>
          <Field label="Text" rule={KNOWLEDGE_RULES.body}>
            <Textarea {...nativeAttrs(KNOWLEDGE_RULES.body)} defaultValue={open?.body ?? ''} rows={18} spellCheck={false} autoComplete="off" className="w-full font-mono" />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <SubmitButton icon={null} pendingLabel="Saving…">
              Save draft
            </SubmitButton>
            <Link href="/settings/ai-hub#knowledge" className={NAV_LINK}>
              Cancel
            </Link>
          </div>
        </CheckedForm>
      )}
    </section>
  );
}

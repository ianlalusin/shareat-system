'use client';

import { useState } from 'react';
import { Button, ConfirmDestructive, Field, FormGrid, FormModal, Input, Textarea } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { retireTermsTemplateAction, saveTermsTemplateAction } from './actions';
import { TERMS_NOTE, type TermsTemplate } from './IssueForm';

/** The voucher terms templates (T-801): add, edit, retire. A refused save keeps what was typed. */
export function TemplatesWindow({ templates }: { templates: TermsTemplate[] }) {
  return (
    <FormModal trigger="Templates" triggerVariant="secondary" triggerIcon="book" title="Terms templates" size="md">
      <TemplateList templates={templates} />
    </FormModal>
  );
}

function TemplateList({ templates }: { templates: TermsTemplate[] }) {
  const [editing, setEditing] = useState<{ id?: string; name: string; body: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = (t: { id?: string; name: string; body: string }) => {
    setError(null);
    setEditing(t);
  };
  const save = async () => {
    if (!editing || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await saveTermsTemplateAction(editing);
      if (!isNavigating(r)) {
        if (r.ok) setEditing(null);
        else setError(r.error);
      }
    } catch (err) {
      setError(actionFailureSentence(err));
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <div className="space-y-4 text-sm">
        <FormGrid>
          <Field label="Name" size="L">
            <Input value={editing.name} maxLength={60} autoFocus autoComplete="off" onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          </Field>
          <Field label="Terms" size="L" note={TERMS_NOTE}>
            <Textarea rows={8} maxLength={2000} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} className="w-full" />
          </Field>
        </FormGrid>
        {error ? <p role="alert" className="font-semibold text-danger">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" icon="close" onClick={() => setEditing(null)}>Back</Button>
          <Button variant="primary" icon="save" disabled={busy} onClick={() => void save()}>Save</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4 text-sm">
      <div className="flex justify-end">
        <Button variant="primary" onClick={() => open({ name: '', body: '' })}>Add</Button>
      </div>
      {templates.length === 0 ? <p className="text-muted">No templates yet.</p> : null}
      <ul className="divide-y divide-surface-border">
        {templates.map((t) => (
          <li key={t.id} className="space-y-2 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">{t.name}</p>
              <div className="flex gap-2">
                <Button variant="secondary" aria-label={`Edit ${t.name}`} onClick={() => open(t)}>Edit</Button>
                <form action={retireTermsTemplateAction}>
                  <input type="hidden" name="id" value={t.id} />
                  <ConfirmDestructive tier="confirm" label="Retire" name={`Retire ${t.name}`} quiet consequence={`Retire the template ${t.name}? Vouchers already issued keep their terms.`} />
                </form>
              </div>
            </div>
            <p className="whitespace-pre-line text-muted">{t.body}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

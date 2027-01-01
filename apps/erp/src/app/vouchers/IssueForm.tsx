'use client';

import { useEffect, useRef, useState, useTransition, type FormEvent } from 'react';
import { nativeAttrs, VOUCHER_ISSUE_RULES } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Button, Checkbox, DialogActions, Field, FieldGroup, FormGrid, FormModal, Input, Segmented, Select, Textarea } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { issueVouchersAction, saveTermsTemplateAction } from './actions';

type Gives = 'items' | 'percent' | 'fixed';
export interface TermsTemplate {
  id: string;
  name: string;
  body: string;
}
interface Options {
  items: { id: string; name: string }[];
  stores: { id: string; name: string }[];
  templates: TermsTemplate[];
  today: string;
}

const GIVES = [{ value: 'items', label: 'Free items' }, { value: 'percent', label: '% off' }, { value: 'fixed', label: 'Peso off' }] as const;
const ITEMS_MAX = 5;
const QUANTITIES = Array.from({ length: 10 }, (_, n) => String(n + 1));
export const TERMS_NOTE = 'Write {last day} or {minimum} where they go. A line with {minimum} is left out when there is no minimum.';

const templateNamed = (templates: readonly TermsTemplate[], reason: string): TermsTemplate | undefined =>
  templates.find((t) => t.name.toLowerCase() === (reason === 'complaint' ? 'complaint' : 'promo'));

/**
 * The Issue window (T-729 S3, T-801). First what the voucher gives, then only that kind's fields, then name, why, how many, the last day, the stores, and the terms.
 * Every box is held here, so a refused save keeps what was typed. The terms follow the Why (the "Promo" or "Complaint" template) until the box is changed.
 */
export function IssueForm(options: Options) {
  return (
    <FormModal trigger="+ Issue" title="Issue vouchers" size="md">
      <IssueFields {...options} />
    </FormModal>
  );
}

function IssueFields({ items, stores, templates, today }: Options) {
  const [gives, setGives] = useState<Gives>('items');
  const [rows, setRows] = useState([{ key: 0, name: '', qty: '1' }]);
  const [fields, setFields] = useState({ percent: '', amountOff: '', maxOff: '', minBill: '', name: '', count: '1', expiresOn: '' });
  const [reason, setReason] = useState('promo');
  const [storeChoice, setStoreChoice] = useState('all');
  const [picked, setPicked] = useState<string[]>([]);
  const [templateId, setTemplateId] = useState(() => templateNamed(templates, 'promo')?.id ?? '');
  const [terms, setTerms] = useState(() => templateNamed(templates, 'promo')?.body ?? '');
  const [edited, setEdited] = useState(false);
  const [saveName, setSaveName] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ error: boolean; words: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuing, startIssue] = useTransition();

  const kind = useRef<HTMLInputElement>(null);
  // The live check reads the kind on an input event only; a hidden box raises none, and until it hears one the new kind's boxes stay off.
  useEffect(() => {
    kind.current?.dispatchEvent(new Event('input', { bubbles: true }));
  }, [gives]);

  const field = (k: keyof typeof fields) => ({ value: fields[k], onChange: (e: { target: { value: string } }) => setFields((f) => ({ ...f, [k]: e.target.value })) });
  const row = (key: number, change: Partial<{ name: string; qty: string }>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...change } : r)));

  const chooseReason = (next: string) => {
    setReason(next);
    if (edited) return;
    const t = templateNamed(templates, next);
    setTemplateId(t?.id ?? '');
    setTerms(t?.body ?? '');
  };

  const saveTemplate = async () => {
    const name = (saveName ?? '').trim();
    setSaved(null);
    setSaving(true);
    try {
      const r = await saveTermsTemplateAction({ name, body: terms });
      if (isNavigating(r)) return;
      if (!r.ok) return setSaved({ error: true, words: r.error });
      setTemplateId(r.id);
      setSaveName(null);
      setSaved({ error: false, words: r.updated ? `Updated the template ${name}.` : `Saved the template ${name}.` });
    } catch (err) {
      setSaved({ error: true, words: actionFailureSentence(err) });
    } finally {
      setSaving(false);
    }
  };

  // The action is called here, not by the form, so React never clears the boxes: a refused save keeps everything typed.
  const issue = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setError(null);
    startIssue(async () => {
      try {
        const r = await issueVouchersAction(fd);
        if (!isNavigating(r)) setError(r.error);
      } catch (err) {
        setError(actionFailureSentence(err));
      }
    });
  };

  return (
    <CheckedForm
      rules={VOUCHER_ISSUE_RULES}
      // @ts-expect-error the form never runs this itself: `issue` calls it and reads the result
      action={issueVouchersAction}
      onSubmitCapture={issue}
      className="space-y-4 text-sm"
    >
      <input ref={kind} type="hidden" name="gives" value={gives} />
      <Segmented label="What it gives" value={gives} options={GIVES} onPick={setGives} />
      {gives === 'items' ? rows.map((r, n) => (
        // One grid per row: item (two tracks) and quantity (one) fill it, so rows never run into each other.
        <FormGrid key={r.key} cols={3}>
          <FieldGroup>
            <Field label="Free item" width="name" {...(n === 0 ? { rule: VOUCHER_ISSUE_RULES.itemName, note: 'One single menu item in each row. Packages and refills are not on this list.' } : {})}>
              <Input {...(n === 0 ? nativeAttrs(VOUCHER_ISSUE_RULES.itemName) : { name: 'itemName' })} list="voucher-items" autoComplete="off" placeholder="Start typing" value={r.name} onChange={(e) => row(r.key, { name: e.target.value })} />
            </Field>
            <Field label="Quantity" width="short">
              <Select name="itemQty" value={r.qty} onChange={(e) => row(r.key, { qty: e.target.value })}>
                {QUANTITIES.map((q) => (
                  <option key={q} value={q}>{q}</option>
                ))}
              </Select>
            </Field>
          </FieldGroup>
        </FormGrid>
      )) : null}
      {gives === 'items' ? (
        <div className="flex flex-wrap gap-2">
          {rows.length < ITEMS_MAX ? (
            <Button variant="secondary" onClick={() => setRows((all) => [...all, { key: all[all.length - 1]!.key + 1, name: '', qty: '1' }])}>
              Add item
            </Button>
          ) : null}
          {rows.length > 1 ? (
            <Button variant="secondary" onClick={() => setRows((all) => all.slice(0, -1))}>
              Remove item
            </Button>
          ) : null}
        </div>
      ) : null}
      <FormGrid>
        {gives === 'percent' ? (
          <>
            <Field label="Percent off" width="short" rule={VOUCHER_ISSUE_RULES.percent}>
              <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.percent)} {...field('percent')} />
            </Field>
            <Field label="Most off (₱)" width="short" rule={VOUCHER_ISSUE_RULES.maxOff} note="Leave blank for no limit.">
              <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.maxOff)} {...field('maxOff')} />
            </Field>
          </>
        ) : null}
        {gives === 'fixed' ? (
          <Field label="Pesos off" width="short" rule={VOUCHER_ISSUE_RULES.amountOff}>
            <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.amountOff)} {...field('amountOff')} />
          </Field>
        ) : null}
        {gives === 'items' ? null : (
          <Field label="Minimum bill (₱)" width="short" rule={VOUCHER_ISSUE_RULES.minBill} note="Leave blank for none.">
            <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.minBill)} {...field('minBill')} />
          </Field>
        )}
      </FormGrid>
      <datalist id="voucher-items">
        {items.map((i) => (
          <option key={i.id} value={i.name} />
        ))}
      </datalist>
      <FormGrid>
        <Field label="Name or note" width="name" rule={VOUCHER_ISSUE_RULES.name}>
          <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.name)} autoComplete="off" placeholder="Anniversary promo" {...field('name')} />
        </Field>
        <Field label="Why" width="short">
          <Select name="reason" value={reason} onChange={(e) => chooseReason(e.target.value)}>
            <option value="promo">Promo</option>
            <option value="complaint">Complaint</option>
          </Select>
        </Field>
        <Field label="How many codes" width="short" rule={VOUCHER_ISSUE_RULES.count} note="1 to 500.">
          <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.count)} {...field('count')} />
        </Field>
        <Field label="Last day" width="short" rule={VOUCHER_ISSUE_RULES.expiresOn}>
          <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.expiresOn)} type="date" min={today} {...field('expiresOn')} />
        </Field>
      </FormGrid>
      <FormGrid cols={2}>
        <Field label="Stores" size="S">
          <Select name="stores" value={storeChoice} onChange={(e) => setStoreChoice(e.target.value)}>
            <option value="all">All stores</option>
            <option value="pick">Only the stores I tick</option>
          </Select>
        </Field>
        <Field label="Template" size="S">
          <Select
            value={templateId}
            onChange={(e) => {
              setTemplateId(e.target.value);
              setTerms(templates.find((t) => t.id === e.target.value)?.body ?? '');
              setEdited(true);
              setSaved(null);
            }}
          >
            <option value="">No template</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </Select>
        </Field>
      </FormGrid>
      <fieldset className="space-y-2" hidden={storeChoice !== 'pick'}>
        <legend className="text-xs text-muted">Stores that honour it</legend>
        <div className="flex flex-wrap gap-4"> {/* form-grid-ok: a row of store ticks, not fields */}
        {stores.map((s) => (
          <Checkbox key={s.id} name="storeId" value={s.id} label={s.name} checked={picked.includes(s.id)} onChange={(e) => setPicked((all) => (e.target.checked ? [...all, s.id] : all.filter((x) => x !== s.id)))} />
        ))}
        </div>
      </fieldset>
      <FormGrid>
        <Field label="Terms" size="L" note={TERMS_NOTE}>
          <Textarea name="terms" rows={5} value={terms} onChange={(e) => { setTerms(e.target.value); setEdited(true); }} className="w-full" />
        </Field>
      </FormGrid>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            setSaved(null);
            setSaveName(templates.find((t) => t.id === templateId)?.name ?? '');
          }}
        >
          Save template
        </Button>
      </div>
      {saveName === null ? null : (
        <div className="space-y-2">
          <FormGrid>
            <Field label="Template name" width="name" note="The same name updates that template.">
              <Input
                value={saveName}
                autoFocus
                autoComplete="off"
                onChange={(e) => setSaveName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  void saveTemplate();
                }}
              />
            </Field>
          </FormGrid>
          <Button variant="secondary" disabled={saving} onClick={() => void saveTemplate()}>
            Save name
          </Button>
        </div>
      )}
      {saved ? <p role={saved.error ? 'alert' : 'status'} className={saved.error ? 'font-semibold text-danger' : 'text-muted'}>{saved.words}</p> : null}
      {error ? <p role="alert" className="font-semibold text-danger">{error}</p> : null}
      <DialogActions>
        <SubmitButton variant="primary" disabled={issuing}>Save</SubmitButton>
      </DialogActions>
    </CheckedForm>
  );
}

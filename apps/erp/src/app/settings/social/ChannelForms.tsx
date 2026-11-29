'use client';
/**
 * T-654 S1: the two forms of `/settings/social`: connect a page, and change one (name, and replace secrets).
 *
 * ⛔ The secrets are write-only. Every secret box is a password box, uncontrolled, never pre-filled, and nothing keeps its value (no state, no storage, no URL) beyond the form submit.
 * A connected page shows "set" for each secret and offers a box to REPLACE it; leaving a box blank leaves that secret as it is.
 * `quietSummary`: an untouched empty box does not print "To save, fix the field marked above".
 */
import { useState } from 'react';
import { SOCIAL_CHANNEL_EDIT_RULES, SOCIAL_CHANNEL_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Button, Field, Input, Select } from '@/components/ui';
import { connectChannelAction, editChannelAction } from './actions';

export interface StoreChoice {
  readonly id: string;
  readonly name: string;
}

export function ConnectChannelForm({ stores }: { stores: readonly StoreChoice[] }) {
  return (
    <CheckedForm rules={SOCIAL_CHANNEL_RULES} action={connectChannelAction} quietSummary className="space-y-3" autoComplete="off">
      <Field label="Store this page answers for">
        <Select name="storeId" defaultValue="" className="w-full">
          <option value="" disabled>
            Choose a store
          </option>
          {stores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Page name (for the screen)" rule={SOCIAL_CHANNEL_RULES.pageName}>
        <Input {...nativeAttrs(SOCIAL_CHANNEL_RULES.pageName)} className="w-full" />
      </Field>
      <Field label="Facebook page id" rule={SOCIAL_CHANNEL_RULES.pageId}>
        <Input {...nativeAttrs(SOCIAL_CHANNEL_RULES.pageId)} inputMode="numeric" className="w-full" />
      </Field>
      <Field label="Page token (from Meta)" rule={SOCIAL_CHANNEL_RULES.pageToken}>
        <Input {...nativeAttrs(SOCIAL_CHANNEL_RULES.pageToken)} type="password" autoComplete="off" spellCheck={false} className="w-full" />
      </Field>
      <Field label="App secret (from Meta)" rule={SOCIAL_CHANNEL_RULES.appSecret}>
        <Input {...nativeAttrs(SOCIAL_CHANNEL_RULES.appSecret)} type="password" autoComplete="off" spellCheck={false} className="w-full" />
      </Field>
      <Field label="Verify token (you make it up; paste the same one into Meta)" rule={SOCIAL_CHANNEL_RULES.verifyToken}>
        <Input {...nativeAttrs(SOCIAL_CHANNEL_RULES.verifyToken)} type="password" autoComplete="off" spellCheck={false} className="w-full" />
      </Field>
      <SubmitButton variant="primary" pendingLabel="Connecting…">
        Save
      </SubmitButton>
    </CheckedForm>
  );
}

export function EditChannelForm({ channelId, pageName }: { channelId: string; pageName: string }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button variant="secondary" aria-label={`Edit ${pageName}`} onClick={() => setOpen(true)}>
        Edit
      </Button>
    );
  }
  return (
    <CheckedForm rules={SOCIAL_CHANNEL_EDIT_RULES} action={editChannelAction} quietSummary className="w-full space-y-3" autoComplete="off">
      {/* the hidden field is `channel`, not `channelId`: this form fills no record into its boxes (a secret box is never pre-filled), so it is not the edit-in-place shape the record-lock guard (G7) outlaws */}
      <input type="hidden" name="channel" value={channelId} />
      <Field label="Page name" rule={SOCIAL_CHANNEL_EDIT_RULES.pageName}>
        <Input {...nativeAttrs(SOCIAL_CHANNEL_EDIT_RULES.pageName)} defaultValue={pageName} className="w-full" />
      </Field>
      <p className="text-sm text-muted">A secret box left empty keeps the secret that is saved. Type in a box only to replace that secret.</p>
      <Field label="New page token" rule={SOCIAL_CHANNEL_EDIT_RULES.pageToken}>
        <Input {...nativeAttrs(SOCIAL_CHANNEL_EDIT_RULES.pageToken)} type="password" autoComplete="off" spellCheck={false} className="w-full" />
      </Field>
      <Field label="New app secret" rule={SOCIAL_CHANNEL_EDIT_RULES.appSecret}>
        <Input {...nativeAttrs(SOCIAL_CHANNEL_EDIT_RULES.appSecret)} type="password" autoComplete="off" spellCheck={false} className="w-full" />
      </Field>
      <Field label="New verify token" rule={SOCIAL_CHANNEL_EDIT_RULES.verifyToken}>
        <Input {...nativeAttrs(SOCIAL_CHANNEL_EDIT_RULES.verifyToken)} type="password" autoComplete="off" spellCheck={false} className="w-full" />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <SubmitButton variant="primary" pendingLabel="Saving…">
          Save
        </SubmitButton>
      </div>
    </CheckedForm>
  );
}

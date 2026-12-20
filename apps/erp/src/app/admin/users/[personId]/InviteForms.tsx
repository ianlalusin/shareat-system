'use client';

/**
 * T-759 (DEF-1065) — Invite, and New link, on the Sign-in accounts card.
 *
 * ⛔ The set-password link is held ONLY in this component's state (the action is called directly, as `ProvisionForm` does for a one-time token): not in a URL, a flash cookie, a log or the
 * audit trail. A reload loses it on purpose. The server action returns it to this form and nothing else.
 */
import { useState } from 'react';
import { inviteLoginAction as inviteOnServer, newLinkAction, type InviteActionState } from '../actions';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Button, Field, FormGrid, Input } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { ADMIN_INVITE_RULES, nativeAttrs } from '@shareat/domain/field-rules';

function LinkShown({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-lg border border-warning bg-warning-soft p-4">
      <div className="space-y-2">
        <Input readOnly value={link} aria-label="Set-password link" className="w-full font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            void navigator.clipboard.writeText(link).then(() => setCopied(true));
          }}
        >
          {copied ? 'Copied' : 'Copy link'}
        </Button>
      </div>
      <p className="text-xs text-warning-ink">Send this to the person. It works once and runs out in about an hour.</p>
    </div>
  );
}

function Result({ state }: { state: InviteActionState | null }) {
  if (!state) return null;
  if (state.kind === 'link') return <LinkShown link={state.link} />;
  return (
    <p role="status" className={state.kind === 'error' ? 'text-sm text-danger-ink' : 'text-sm text-warning-ink'}>
      {state.message}
    </p>
  );
}

/** The Email field and Invite button. `hasLogin` hides the form after a login is made, but the link just returned stays on screen. */
export function InviteForm({ personId, hasLogin }: { personId: string; hasLogin: boolean }) {
  const [state, setState] = useState<InviteActionState | null>(null);
  const [busy, setBusy] = useState(false);
  // A thin forwarder to the server action of the same name: it only keeps the returned link in this component's state.
  const inviteLoginAction = async (formData: FormData) => {
    setBusy(true);
    try {
      setState(await inviteOnServer(formData));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      {!hasLogin && (
        <CheckedForm rules={ADMIN_INVITE_RULES} action={inviteLoginAction} className="space-y-2">
          <input type="hidden" name="personId" value={personId} />
          <FormGrid>
            <Field label="Email" rule={ADMIN_INVITE_RULES.email}>
              <Input {...nativeAttrs(ADMIN_INVITE_RULES.email)} type="email" autoComplete="off" placeholder="name@example.com" className="w-full" disabled={busy} />
            </Field>
          </FormGrid>
          <SubmitButton variant="secondary" disabled={busy}>Invite</SubmitButton>
        </CheckedForm>
      )}
      <Result state={state} />
    </div>
  );
}

/** A fresh link for a login that has never been used. The server refuses once the person has signed in. */
export function NewLinkButton({ personId }: { personId: string }) {
  const [state, setState] = useState<InviteActionState | null>(null);
  const [busy, setBusy] = useState(false);
  const action = async (formData: FormData) => {
    setBusy(true);
    try {
      setState(await newLinkAction(formData));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 space-y-2">
      <form action={action}>
        <input type="hidden" name="personId" value={personId} />
        <SubmitButton variant="secondary" disabled={busy}>New link</SubmitButton>
      </form>
      <Result state={state} />
    </div>
  );
}

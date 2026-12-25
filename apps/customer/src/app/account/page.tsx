'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button, Card, ErrorLine, PageTitle } from '@/components/ui';
import { historyWords, memberApi, rewardValueText, untilText, type MemberCardView } from '@/data/http-member';

/**
 * T-734 S3 - the diner's loyalty card: sign up, sign in, my card, rewards, Get code / Cancel code, sign out, and "Use my card at this table". Everything is a real call to
 * /api/diner/member/*; the phone keeps no password and no points. Motion: motion-screen / motion-pop (globals.css), short and off under reduced motion.
 */
const inputClass = 'mt-2 min-h-[44px] w-full rounded-md border border-input bg-background px-4 text-base';

function SetPassword({ onDone, onSignedOut }: { onDone: () => void; onSignedOut: () => void }) {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await memberApi.setPassword(current, password);
    setBusy(false);
    if (r.ok) onDone();
    else setError(r.reason);
  }

  return (
    <div className="motion-screen">
      <PageTitle hint="A manager gave you a temporary password. Choose your own now.">Set a new password</PageTitle>
      <Card>
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <label className="block text-sm font-medium">
            Temporary password (the one the manager gave you)
            <input name="currentPassword" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={inputClass} />
          </label>
          <label className="block text-sm font-medium">
            New password (at least 8 characters)
            <input name="newPassword" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
          </label>
          {error ? <ErrorLine>{error}</ErrorLine> : null}
          <Button type="submit" className="w-full" disabled={busy || current.length < 1 || password.length < 8}>
            Save my password
          </Button>
          <Button type="button" variant="secondary" className="w-full" onClick={() => void memberApi.signOut().then(onSignedOut)}>
            Sign out
          </Button>
        </form>
      </Card>
    </div>
  );
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await memberApi.signIn({ phone, password });
    setBusy(false);
    if (r.ok) onDone();
    else setError(r.reason);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <label className="block text-sm font-medium">
        Mobile number
        <input name="phone" inputMode="tel" autoComplete="tel" maxLength={16} value={phone} onChange={(e) => setPhone(e.target.value)} className={inputClass} />
      </label>
      <label className="block text-sm font-medium">
        Password
        <input name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
      </label>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <Button type="submit" className="w-full" disabled={busy}>
        Sign in
      </Button>
      <p className="text-xs text-muted-foreground">Forgot your password? Ask a manager at the store.</p>
    </form>
  );
}

function SignUp({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [cardCode, setCardCode] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [birthday, setBirthday] = useState('');
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState<{ version: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void memberApi.consent().then((r) => {
      if (!alive) return;
      if (r.ok) setNotice({ version: r.value.version, text: r.value.text });
      else setError(r.reason);
    });
    return () => {
      alive = false;
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!notice) return;
    setBusy(true);
    setError(null);
    const r = await memberApi.signUp({ name, phone, cardCode, password, email, birthday, consent, consentVersion: notice.version });
    setBusy(false);
    if (r.ok) onDone();
    else setError(r.reason);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <label className="block text-sm font-medium">
        Your name
        <input name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
      </label>
      <label className="block text-sm font-medium">
        Mobile number
        <input name="phone" inputMode="tel" autoComplete="tel" maxLength={16} placeholder="0917 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputClass} />
      </label>
      <label className="block text-sm font-medium">
        Card code
        <input name="cardCode" autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={16} value={cardCode} onChange={(e) => setCardCode(e.target.value.toUpperCase())} className={inputClass} />
        <span className="mt-2 block text-xs font-normal text-muted-foreground">Ask the cashier for your card code.</span>
      </label>
      <label className="block text-sm font-medium">
        Password (at least 8 characters)
        <input name="password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
      </label>
      <label className="block text-sm font-medium">
        Email (optional)
        <input name="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
      </label>
      <label className="block text-sm font-medium">
        Birthday (optional)
        <input name="birthday" type="date" autoComplete="bday" value={birthday} onChange={(e) => setBirthday(e.target.value)} className={inputClass} />
      </label>
      <p className="rounded-md bg-muted px-4 py-2 text-sm">{notice ? notice.text : 'Loading the privacy notice…'}</p>
      <label className="flex min-h-[44px] items-start gap-2 text-sm">
        <input type="checkbox" name="consent" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-5 w-5 accent-[hsl(var(--primary))]" />
        <span>I have read this and I agree.</span>
      </label>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <Button type="submit" className="w-full" disabled={busy || !consent || !notice}>
        Create my card
      </Button>
    </form>
  );
}

function CardView({ card, reload, onSignedOut }: { card: MemberCardView; reload: () => Promise<void>; onSignedOut: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // The countdown and the "applied by the cashier" state refresh while a code is showing.
  useEffect(() => {
    if (card.codes.length === 0) return;
    const t = setInterval(() => {
      setNow(Date.now());
      void reload();
    }, 10_000);
    return () => clearInterval(t);
  }, [card.codes.length, reload]);

  async function act(key: string, run: () => Promise<{ ok: true } | { ok: false; reason: string }>) {
    setBusy(key);
    setError(null);
    const r = await run();
    if (!r.ok) setError(r.reason);
    await reload();
    setBusy(null);
  }

  const link = card.table?.link;
  const canSpend = link === 'mine_by_diner';

  return (
    <div className="space-y-4">
      <Card className="motion-screen text-center">
        <p className="text-sm text-muted-foreground">Hello, {card.name}</p>
        <p className="text-4xl font-bold" aria-live="polite">{card.available.toLocaleString('en-PH')}</p>
        <p className="text-sm">points you can use{card.held > 0 ? ` (${card.held.toLocaleString('en-PH')} more are held for a code)` : ''}</p>
      </Card>

      {card.codes.map((c) => (
        <Card key={c.redemptionId} className="motion-pop space-y-2 text-center">
          <p className="text-sm font-medium">{c.rewardName}</p>
          <p className="font-mono text-4xl font-bold tracking-widest" aria-label={`Your code is ${c.code.split('').join(' ')}`}>{c.code}</p>
          {c.status === 'applied' ? (
            <p className="text-sm text-muted-foreground">Your cashier has put this on your bill.</p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">Show this code to your cashier. It lasts another {untilText(c.expiresAt, now)}.</p>
              <Button variant="secondary" disabled={busy !== null} onClick={() => void act(`c${c.redemptionId}`, () => memberApi.cancelCode(c.redemptionId))}>
                Cancel code
              </Button>
            </>
          )}
        </Card>
      ))}

      {error ? <ErrorLine>{error}</ErrorLine> : null}

      <Card className="motion-screen space-y-4">
        <h2 className="text-base font-semibold">Use my points at this table</h2>
        {!card.table ? (
          <p className="text-sm text-muted-foreground">Join your table first (on the Ordering page), then come back here.</p>
        ) : !card.table.loyaltyOn ? (
          <p className="text-sm text-muted-foreground">Loyalty points are not on at this store.</p>
        ) : link === 'none' ? (
          <Button className="w-full" disabled={busy !== null} onClick={() => void act('link', memberApi.link)}>
            Use my card at this table
          </Button>
        ) : link === 'other' ? (
          <p className="text-sm text-muted-foreground">Another card is already used at this table, so you can see your points but not use them here.</p>
        ) : link === 'mine_by_cashier' ? (
          <p className="text-sm text-muted-foreground">Your cashier added your card to this table. It earns points, but to use points your card must be added here in the app.</p>
        ) : card.rewards.length === 0 ? (
          <p className="text-sm text-muted-foreground">There are no rewards at this store right now.</p>
        ) : (
          <ul className="space-y-2">
            {card.rewards.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 rounded-md border border-border px-4 py-2">
                <div className="min-w-0">
                  <p className="font-medium">{r.name}</p>
                  <p className="text-xs text-muted-foreground">{rewardValueText(r)} · {r.pointsCost.toLocaleString('en-PH')} points{r.missing > 0 ? ` · ${r.missing.toLocaleString('en-PH')} more needed` : ''}</p>
                </div>
                <Button className="shrink-0" disabled={!canSpend || r.missing > 0 || busy !== null} onClick={() => void act(`g${r.id}`, () => memberApi.getCode(r.id))}>
                  Get code
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="motion-screen space-y-2">
        <h2 className="text-base font-semibold">My points</h2>
        {card.history.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing yet. You earn points when you pay a bill with your card on it.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {card.history.map((h, i) => (
              <li key={`${h.at}-${i}`} className="flex items-center justify-between py-2">
                <span>
                  {historyWords(h.kind)}
                  <span className="block text-xs text-muted-foreground">{new Date(h.at).toLocaleDateString('en-PH', { dateStyle: 'medium' })}</span>
                </span>
                <span className={h.points < 0 ? 'text-destructive' : ''}>{h.points > 0 ? '+' : ''}{h.points.toLocaleString('en-PH')}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Button variant="secondary" className="w-full" onClick={() => void memberApi.signOut().then(onSignedOut)}>
        Sign out
      </Button>
      <p className="text-xs text-muted-foreground">If you do not use your card for 3 years, it is deleted along with your name and mobile number.</p>
    </div>
  );
}

export default function Page() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [card, setCard] = useState<MemberCardView | null>(null);
  const [loading, setLoading] = useState(true);
  const [mustChange, setMustChange] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const r = await memberApi.card();
    if (r.ok) {
      setCard(r.value.card);
      setMustChange(false);
      setError(null);
    } else if (r.status === 403) {
      // A manager's temporary password: nothing else works until the member chooses their own.
      setCard(null);
      setMustChange(true);
    } else if (r.status === 401) setCard(null);
    else setError(r.reason);
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (loading) return <p className="mt-8 text-center text-sm text-muted-foreground">Loading…</p>;
  if (mustChange) return <SetPassword onDone={() => void reload()} onSignedOut={() => setMustChange(false)} />;
  if (card) return <CardView card={card} reload={reload} onSignedOut={() => setCard(null)} />;

  const tabs: readonly { key: 'signin' | 'signup'; label: string }[] = [
    { key: 'signin', label: 'Sign in' },
    { key: 'signup', label: 'Sign up' },
  ];

  return (
    <div className="motion-screen">
      <PageTitle hint="A card is optional. You can order without one.">My loyalty card</PageTitle>
      <div className="mb-4 grid grid-cols-2 gap-2" role="tablist" aria-label="Account mode">
        {tabs.map(({ key, label }, idx) => {
          const selected = mode === key;
          return (
            <Button
              key={key}
              id={`account-tab-${key}`}
              role="tab"
              aria-selected={selected}
              aria-controls="account-panel"
              tabIndex={selected ? 0 : -1}
              variant={selected ? 'primary' : 'secondary'}
              onClick={() => setMode(key)}
              onKeyDown={(e) => {
                let next: number | null = null;
                if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
                else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
                else if (e.key === 'Home') next = 0;
                else if (e.key === 'End') next = tabs.length - 1;
                if (next === null) return;
                e.preventDefault();
                setMode(tabs[next]!.key);
                e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
              }}
            >
              {label}
            </Button>
          );
        })}
      </div>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <div id="account-panel" role="tabpanel" aria-labelledby={`account-tab-${mode}`}>
        <Card>{mode === 'signin' ? <SignIn onDone={() => void reload()} /> : <SignUp onDone={() => void reload()} />}</Card>
      </div>
    </div>
  );
}

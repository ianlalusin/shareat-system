import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPulsePoller, fetchPulseFromServer, fetchPulseShared, PulseAuthError, titleFor, type Pulse } from '../src/app/inbox/pulse-poller';

/**
 * T-665 S0 + S0b - the poller (pure, fake timers) and the screens as source tests. The behaviour against a database is in
 * packages/domain/tests/integration/t665-s0-connect-copy-and-pulse.test.ts.
 * MUTANTS (each goes red): a refresh on every answer; no refresh on a change; polling while hidden; the first answer counted as a change; two asks in flight at once; the title
 * not showing the count; the route without no-store / 401 / 403; the sidebar badge not on the Inbox link; polling on after a 401/403; a fetch without a timeout; the sidebar asking on its own while the page poller's answer is fresh; the connect form still asking for secrets when a copy is possible; the edit
 * form without the one-secret-for-every-page note.
 */
const SRC = join(__dirname, '..', 'src');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8').split('\r\n').join('\n');

const P = (t: string | null, n = 0): Pulse => ({ latestInboundAt: t, unanswered: n });

describe('the pulse poller', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(answers: Pulse[], visible = () => true) {
    const asked: number[] = [];
    const changes: Pulse[] = [];
    const seen: Pulse[] = [];
    let i = 0;
    const poller = createPulsePoller({
      fetchPulse: async () => {
        asked.push(Date.now());
        return answers[Math.min(i++, answers.length - 1)]!;
      },
      intervalMs: 10_000,
      isVisible: visible,
      onChange: (p) => changes.push(p),
      onPulse: (p) => seen.push(p),
    });
    return { poller, asked, changes, seen };
  }

  it('refreshes only when the newest time CHANGES, never on the first answer or an unchanged one [kills: refresh on every answer; the first answer a change]', async () => {
    const s = setup([P('t1', 2), P('t1', 2), P('t2', 3), P('t2', 3)]);
    s.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.changes).toHaveLength(0); // baseline
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.changes).toHaveLength(0); // same time
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.changes.map((c) => c.latestInboundAt)).toEqual(['t2']); // new message
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.changes).toHaveLength(1);
    expect(s.seen).toHaveLength(4); // the title and badge see every answer
    s.poller.stop();
  });

  it('asks every 10 seconds while visible and NOT at all while hidden, and asks at once when it can [kills: polling while hidden]', async () => {
    let visible = true;
    const s = setup([P('t1')], () => visible);
    s.poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.asked).toHaveLength(4);
    visible = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.asked).toHaveLength(4);
    await s.poller.tick(); // focus while hidden: nothing
    expect(s.asked).toHaveLength(4);
    visible = true;
    await s.poller.tick(); // the tab came back: ask at once
    expect(s.asked).toHaveLength(5);
    s.poller.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.asked).toHaveLength(5);
  });

  it('a slow answer is not asked over: one ask in flight at a time [kills: overlapping asks]', async () => {
    let calls = 0;
    let release: (p: Pulse) => void = () => undefined;
    const poller = createPulsePoller({
      fetchPulse: () => {
        calls++;
        return new Promise<Pulse>((r) => {
          release = r;
        });
      },
      intervalMs: 10_000,
      isVisible: () => true,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(35_000);
    expect(calls).toBe(1);
    release(P('t'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(2);
    poller.stop();
  });

  it('a failed ask is survived and asked again [kills: a poller that dies on the first error]', async () => {
    let n = 0;
    const seen: Pulse[] = [];
    const poller = createPulsePoller({
      fetchPulse: async () => {
        if (++n === 1) throw new Error('offline');
        return P('t', 1);
      },
      intervalMs: 10_000,
      isVisible: () => true,
      onPulse: (p) => seen.push(p),
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen).toHaveLength(1);
    poller.stop();
  });

  it('the tab title carries the count: "(3) Inbox", and the plain title when nothing waits [kills: no count in the title]', () => {
    expect(titleFor(3, 'Inbox — Shareat System')).toBe('(3) Inbox');
    expect(titleFor(0, 'Inbox — Shareat System')).toBe('Inbox — Shareat System');
  });
});

describe('the pulse ask (S0b audit fixes)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('stops polling for good after a refused ask (401/403: session ended) [kills: polling on after a 401]', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const poller = createPulsePoller({
      fetchPulse: async () => {
        calls++;
        throw new PulseAuthError('401');
      },
      intervalMs: 10_000,
      isVisible: () => true,
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toBe(1);
    await poller.tick();
    poller.start();
    expect(calls).toBe(1);
  });

  it('the server ask turns 401 and 403 into a refusal, and carries an 8 s timeout signal [kills: no timeout; a 401 treated as a plain miss]', async () => {
    for (const status of [401, 403]) {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status })));
      await expect(fetchPulseFromServer()).rejects.toBeInstanceOf(PulseAuthError);
    }
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ latestInboundAt: 't1', unanswered: 2 }) }));
    vi.stubGlobal('fetch', f);
    expect(await fetchPulseFromServer()).toEqual({ latestInboundAt: 't1', unanswered: 2 });
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const spy = vi.spyOn(AbortSignal, 'timeout');
    await fetchPulseFromServer();
    expect(spy).toHaveBeenCalledWith(8000);
  });

  it('the sidebar reuses the fresh page-poller answer and asks on its own only when it is stale [kills: two requests per tab]', async () => {
    vi.useFakeTimers();
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ latestInboundAt: 't1', unanswered: 4 }) }));
    vi.stubGlobal('fetch', f);
    await fetchPulseFromServer(); // the page poller's ask
    expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await fetchPulseShared()).toEqual({ latestInboundAt: 't1', unanswered: 4 });
    expect(f).toHaveBeenCalledTimes(1); // reused
    await vi.advanceTimersByTimeAsync(20_000); // the page poller is gone: stale
    await fetchPulseShared();
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe('the screens', () => {
  it('the pulse route is private, refuses without a session (401) and without the capability (403), and never caches [kills: a missing status or cache header]', () => {
    const route = read('app/api/inbox/pulse/route.ts');
    expect(route).toContain("'cache-control': 'no-store'");
    expect(route).toContain('status: 401');
    expect(route).toContain('status: 403');
    expect(route).toContain('inboxPulse(tx, actor)');
    expect(route).toContain('currentSession()');
    expect(route).toContain('shortcut: polling every 10 s; upgrade to server-sent events or the Firestore mirror only if the request load shows up in the performance feed.');
  });

  it('/inbox and /inbox/[id] both mount the live poller, which refreshes the router, chimes only after an interaction, and sets the title [kills: a screen without the poller]', () => {
    expect(read('app/inbox/page.tsx')).toContain('<InboxLive />');
    expect(read('app/inbox/[id]/page.tsx')).toContain('<InboxLive />');
    const live = read('app/inbox/InboxLive.tsx');
    expect(live).toContain('router.refresh()');
    expect(live).toContain('INBOX_POLL_MS = 10_000');
    expect(live).toMatch(/if \(interacted\) chime\(\)/);
    expect(live).toContain("addEventListener('pointerdown'");
    expect(live).toContain("document.visibilityState === 'visible'");
    expect(live).toContain('titleFor(');
    expect(live).toContain('shortcut: polling every 10 s; upgrade to server-sent events or the Firestore mirror only if the request load shows up in the performance feed.');
  });

  it('the sidebar Inbox link carries the unanswered count, polled every 30 s [kills: no badge on the link]', () => {
    const nav = read('components/shell/SidebarNav.tsx');
    expect(nav).toMatch(/link\.href === '\/inbox' && <InboxCount \/>/);
    const badge = read('components/shell/InboxCount.tsx');
    expect(badge).toContain('SIDEBAR_POLL_MS = 30_000');
    expect(badge).toContain('if (n <= 0) return null');
    expect(badge).toContain('fetchPulse: fetchPulseShared'); // [kills: the sidebar asking on its own]
  });

  it('the pulse query counts OPEN conversations only and takes the newest time without touching the message history [kills: the lateral join running for done conversations]', () => {
    const repo = readFileSync(join(__dirname, '..', '..', '..', 'packages', 'db', 'src', 'repo', 'social.ts'), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
    const fn = repo.slice(repo.indexOf('export async function inboxPulse'), repo.indexOf('export interface ConversationHead'));
    expect(fn).toContain("where c.org_id = ${orgId} and c.status = 'open' and ch.store_id in");
    const latest = fn.slice(fn.indexOf('const latestRows'), fn.indexOf('const waitingRows'));
    expect(latest).not.toContain('social_messages');
  });

  it('connecting a further page asks only store, name, id and token; the first page keeps the full form; edit explains the one shared secret [kills: secret boxes shown when a copy is possible]', () => {
    const forms = read('app/settings/social/ChannelForms.tsx');
    expect(forms).toContain('if (copySecrets) {');
    const copyForm = forms.slice(forms.indexOf('if (copySecrets) {'), forms.indexOf('<CheckedForm rules={SOCIAL_CHANNEL_RULES}'));
    expect(copyForm).toContain('<CheckedForm rules={SOCIAL_CHANNEL_COPY_RULES}');
    expect(copyForm).toContain('The app secret and verify token are copied from a page that already works');
    expect(copyForm).not.toMatch(/appSecret|verifyToken|App secret|Verify token/); // no secret box when a copy is possible
    const fullForm = forms.slice(forms.indexOf('<CheckedForm rules={SOCIAL_CHANNEL_RULES}'), forms.indexOf('export function EditChannelForm'));
    expect(fullForm).toContain('App secret (from Meta)');
    expect(fullForm).toContain('Verify token (you make it up');
    expect(forms).toContain('Changing the app secret or verify token here changes it for this page only; Meta uses one secret for every page.');
    expect(forms).toContain('New app secret');
    expect(forms).toContain('New verify token');
    const page = read('app/settings/social/page.tsx');
    expect(page).toContain('canCopyAppSecrets(tx, actor)');
    expect(page).toContain('copySecrets={copySecrets}');
  });
});

'use client';
/**
 * Ask ERP - the floating button and its side panel. T-641 (docs/tasks/641-ask-erp.md).
 *
 * Mounted once by `AppShell`, only for a person who holds `use_ask_erp`; `AppShell` already leaves it out of /pos, /clock and sign-in (it returns bare children there).
 * Presentation only: the server action authorizes again, asserts the same field rule and reads every figure through its own capability. The conversation lives in this component only.
 *
 * What the person sees: a question box ruled by `ASK_ERP_RULES` (1 to 500 characters; the house live check and the count), the last ten turns kept, an answer with the screens its
 * figures came from as links (built by the server from the tools that ran, never written by the model), and, plainly, that an answer is to be checked on its screen.
 *
 * The form is a house `CheckedForm` so the rule is checked live and Ask is truly disabled while it fails. A valid submit is taken over here (`onSubmitCapture` stops React's own
 * form action, because the reply is shown in the panel and a form action's return value is not); the same server action is the form's `action` for a browser without scripts.
 */
import Link from 'next/link';
import { actionFailureSentence } from '@/lib/action-failure';
import { useEffect, useLayoutEffect, useRef, useState, useTransition, type FormEvent, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { ASK_ERP_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Banner, Button, Field, Textarea } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { NAV_LINK } from '@/components/action-link';
import { ShareatIcon } from '@/components/ui/ShareatIcon';
import { askErpAction, askErpFormAction, type AskReply } from '../../app/ask-erp/actions';
import { AnswerText } from './AnswerText';
import { DEFAULT_DOCK, clampDock, dockInsets, isDefaultDock, isDrag, readDock, snapDock, writeDock, type Dock } from './dock';

/** The turns sent back with a question (the server keeps the last ten too; a test pins both to the domain's number). */
const KEEP_TURNS = 10;
const QUESTION_ID = 'ask-erp-question';

interface Source {
  label: string;
  /** Absent for a private document (T-752): named by its title, no screen to open. */
  href?: string;
}
interface Turn {
  role: 'user' | 'assistant';
  content: string;
  sources?: Source[];
}

const EXAMPLES = ['What is our cost driver this month?', 'Anything unusual this week?', 'How do I record an expense?'];

export function AskErpLauncher() {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const log = useRef<HTMLDivElement>(null);
  // T-652: the closed launcher is a slim tab docked to a side edge that can be dragged. `dock` is where it rests; `live` is where it is while a pointer drags it.
  const [dock, setDock] = useState<Dock>(DEFAULT_DOCK);
  const [live, setLive] = useState<{ x: number; y: number } | null>(null);
  const press = useRef<{ x: number; y: number; grab: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  // F8: the stored position is read (and clamped to THIS window) before the first paint, and again on resize / rotation; until then the tab is hidden, so it never jumps.
  const [placed, setPlaced] = useState(false);
  // 3 Dec 2026 (T-672 phone rows): under 768px the tab is a small round button in the bottom-left corner above the safe area, not a slab on the right edge,
  // so it never sits over a row's controls (which end at the right edge). It does not drag there.
  const [phone, setPhone] = useState(false);
  const tab = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const fit = (d: Dock) =>
      clampDock(d, { viewportHeight: window.innerHeight, ...dockInsets(window.innerWidth), tabHeight: tab.current?.getBoundingClientRect().height || 44 });
    setDock(fit(readDock()));
    setPlaced(true);
    const mq = window.matchMedia('(max-width: 767px)');
    setPhone(mq.matches);
    const onResize = () => {
      setPhone(window.matchMedia('(max-width: 767px)').matches);
      setDock((d) => fit(d));
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  useEffect(() => {
    if (open) document.getElementById(QUESTION_ID)?.focus();
  }, [open]);
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [turns, pending]);

  function ask(form: HTMLFormElement) {
    const box = form.elements.namedItem('question');
    const q = box instanceof HTMLTextAreaElement ? box.value.trim() : '';
    if (q === '' || pending) return;
    const history = turns.slice(-KEEP_TURNS).map(({ role, content }) => ({ role, content }));
    const data = new FormData();
    data.set('question', q);
    data.set('history', JSON.stringify(history));
    setTurns((t) => [...t, { role: 'user', content: q }]);
    setError(null);
    form.reset();
    setCount(0);
    startTransition(async () => {
      let reply: AskReply;
      try {
        reply = await askErpAction(data);
      } catch (err) {
        reply = { ok: false, error: actionFailureSentence(err) };
      }
      if (reply.ok) {
        setTurns((t) => [...t, { role: 'assistant', content: reply.answer, sources: reply.sources }]);
        setWarning(reply.warning);
      } else setError(reply.error);
    });
  }

  function fill(example: string) {
    const box = document.getElementById(QUESTION_ID);
    if (!(box instanceof HTMLTextAreaElement)) return;
    box.value = example;
    // the form's own live check listens for `input`
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
    setCount(example.length);
  }

  if (!open) {
    const onDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (phone) return;
      const box = e.currentTarget.getBoundingClientRect();
      press.current = { x: e.clientX, y: e.clientY, grab: e.clientY - box.top, moved: false };
      dragged.current = false;
      e.currentTarget.setPointerCapture(e.pointerId);
    };
    const onMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
      const p = press.current;
      if (!p) return;
      if (!p.moved && !isDrag(e.clientX - p.x, e.clientY - p.y)) return;
      p.moved = true;
      dragged.current = true;
      setLive({ x: e.clientX, y: e.clientY - p.grab });
    };
    const onUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
      const p = press.current;
      press.current = null;
      if (!p || !p.moved) return; // a short press: the click that follows opens the panel
      const next = snapDock({
        x: e.clientX,
        y: e.clientY,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        ...dockInsets(window.innerWidth), // clear of the phone TopBar (56px) and the bottom 16px
        tabHeight: e.currentTarget.getBoundingClientRect().height,
        grabOffsetY: p.grab,
      });
      setLive(null);
      setDock(next);
      writeDock(next);
    };
    // Default resting state: sleek centered bottom textbar dock (matches Ian's redesign spec). Dragging snaps it to either side edge.
    const atDefault = !live && !phone && isDefaultDock(dock);
    const style: CSSProperties = phone
      ? { bottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)', left: '50%', transform: 'translateX(-50%)', borderRadius: 9999 }
      : live
        ? { top: live.y, left: live.x - 22, borderRadius: 16 }
        : atDefault
          ? { bottom: 16, left: '50%', transform: 'translateX(-50%)', borderRadius: 18 }
          : dock.side === 'left'
            ? { top: `${dock.topPct}%`, left: 0, borderRadius: '0 12px 12px 0', borderLeftWidth: 0 }
            : { top: `${dock.topPct}%`, right: 0, borderRadius: '12px 0 0 12px', borderRightWidth: 0 };
    return (
      <button
        type="button"
        aria-label="Ask ERP"
        data-ask-erp-tab
        data-dock-side={dock.side}
        ref={tab}
        style={placed ? style : { ...style, visibility: 'hidden' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => {
          press.current = null;
          setLive(null);
        }}
        onClick={() => {
          if (dragged.current) {
            dragged.current = false; // the release of a drag is not a press
            return;
          }
          setOpen(true);
        }}
        className={`erp-ask-dock fixed z-40 inline-flex min-h-11 min-w-11 touch-none select-none items-center gap-2 border border-surface-border bg-surface text-sm font-medium text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink print:hidden ${atDefault ? 'w-[min(32rem,calc(100vw-18rem))] justify-start px-4' : 'justify-center px-2'}`}
      >
        <ShareatIcon name="spark" className="h-5 w-5 shrink-0" />
        <span className={atDefault ? 'flex-1 text-left' : 'hidden sm:inline'}>{atDefault ? 'Ask ERP about sales, expenses, or how to…' : 'Ask ERP'}</span>
        {atDefault ? <span className="rounded-lg bg-brand px-2 py-1 text-xs font-semibold text-white">Ask</span> : null}
      </button>
    );
  }

  return (
    <aside
      aria-label="Ask ERP"
      className="erp-ask-panel fixed bottom-4 left-1/2 z-50 flex max-h-[75dvh] w-[min(42rem,calc(100vw-1.5rem))] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-surface-border bg-surface print:hidden"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <div className="flex shrink-0 items-start justify-between gap-4 border-b border-surface-border px-4 py-2">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ink">Ask ERP</h2>
          <p className="mt-0.5 text-xs text-muted">Answers come from the company&apos;s documents and the screens you may open. Check an important figure on its screen.</p>
        </div>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>

      <div ref={log} role="log" aria-live="polite" aria-busy={pending} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {turns.length === 0 ? (
          <div className="space-y-2">
            <p className="text-sm text-ink">Ask how something works, or about a store&apos;s figures for a period.</p>
            <ul className="space-y-2">
              {EXAMPLES.map((ex) => (
                <li key={ex}>
                  <Button variant="secondary" icon={null} className="text-left" onClick={() => fill(ex)}>
                    {ex}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {turns.map((t, i) =>
          t.role === 'user' ? (
            <p key={i} className="ml-8 whitespace-pre-wrap rounded-[12px] bg-canvas px-4 py-2 text-sm text-ink">
              {t.content}
            </p>
          ) : (
            <div key={i} className="space-y-1">
              <p className="whitespace-pre-wrap text-sm text-ink">
                <AnswerText text={t.content} />
              </p>
              {t.sources && t.sources.length > 0 ? (
                <ul className="flex flex-wrap gap-x-4">
                  {t.sources.map((s) => (
                    <li key={s.href ?? `doc:${s.label}`}>
                      {s.href ? (
                        <Link href={s.href} className={NAV_LINK}>
                          {s.label}
                        </Link>
                      ) : (
                        <span className="text-sm text-muted">{s.label}</span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ),
        )}
        {pending ? <p className="text-sm text-muted">Looking that up...</p> : null}
        {error ? <Banner tone="error">{error}</Banner> : null}
        {warning ? <Banner tone="warning">{warning}</Banner> : null}
      </div>

      <CheckedForm
        rules={ASK_ERP_RULES}
        action={askErpFormAction}
        className="shrink-0 space-y-2 border-t border-surface-border px-4 py-2"
        onSubmitCapture={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          ask(e.currentTarget);
        }}
      >
        <div onInput={(e) => setCount((e.target as HTMLTextAreaElement).value.length)}>
          <Field label="Your question" rule={ASK_ERP_RULES.question}>
            <Textarea
              {...nativeAttrs(ASK_ERP_RULES.question)}
              id={QUESTION_ID}
              rows={3}
              className="w-full"
              placeholder="Type your question"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
          </Field>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs tabular-nums text-muted">
            {count}/{ASK_ERP_RULES.question.max}
          </span>
          <SubmitButton variant="primary" icon={null} disabled={pending}>
            Ask
          </SubmitButton>
        </div>
      </CheckedForm>
    </aside>
  );
}

'use client';
/**
 * T-684 (Ian, 5 Dec 2026) — a save must not throw the page back to the top.
 *
 * ⭐ Mechanism, and why (read against node_modules/next/dist/docs, Next 16.4): the App Router scrolls to the top
 * of the page on every navigation, and a server action that ends in `redirect()` (flash message, ?tab=, T-680) is
 * one. The framework has NO switch for that: `<Form scroll>` / `<Link scroll={false}>` / `router.push(..., { scroll:
 * false })` exist, but `<Form scroll>` is documented as ignored when `action` is a function, and a `redirect()`
 * thrown on the server has no options. So this is the "ONE small client component in the root layout" of the spec.
 *
 * How it works: a capture-phase `submit` listener (a real submit, a `requestSubmit()` from a switch or select, an Enter
 * in a price box) records `{ pathname, scrollY }`. For the next few seconds, if the page lands back on the SAME
 * pathname and the browser has jumped up, the position is put back. It stands down when: the pathname is different
 * (a different page still starts at the top), the URL carries a `#hash`, the person scrolls/touches/types themselves,
 * or the time runs out. GET forms (filters, search) are not touched: new results start at the top. A form can opt out with
 * `data-keep-scroll="off"`.
 *
 * R3: a refusal (error/warning banner) renders at the top of the page; keeping scroll must not hide it, so after a
 * restore an error banner that is out of view is scrolled into view. A success needs nothing: the Toaster is fixed.
 */
import { useEffect } from 'react';
import { decideRestore, isActionForm, WATCH_MS, type Pending } from './keep-scroll';

export function KeepScroll() {
  useEffect(() => {
    let pending: Pending | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;

    const stop = () => {
      pending = null;
      if (timer) clearTimeout(timer);
      if (settle) clearTimeout(settle);
      timer = settle = undefined;
    };

    const onSubmit = (e: Event) => {
      const form = e.target;
      if (!(form instanceof HTMLFormElement) || !isActionForm(form)) return;
      stop();
      pending = { pathname: window.location.pathname, y: window.scrollY, at: Date.now() };
      timer = setTimeout(stop, WATCH_MS);
    };

    const reveal = () => {
      const banner = document.querySelector<HTMLElement>('[role="alert"]');
      if (!banner) return;
      const r = banner.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) banner.scrollIntoView({ block: 'center' });
    };

    const onScroll = () => {
      if (!pending) return;
      const d = decideRestore(pending, { pathname: window.location.pathname, hash: window.location.hash, y: window.scrollY });
      if (d.action === 'stop') return stop();
      if (d.action !== 'restore') return;
      window.scrollTo(0, d.y);
      if (settle) clearTimeout(settle);
      settle = setTimeout(() => {
        reveal();
        stop();
      }, 600);
    };

    const onPerson = () => {
      // Only a person's own scroll/touch/key AFTER a submit cancels; the submit's own Enter/click came before it.
      if (pending) stop();
    };

    document.addEventListener('submit', onSubmit, true);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('wheel', onPerson, { passive: true });
    window.addEventListener('touchmove', onPerson, { passive: true });
    window.addEventListener('keydown', onPerson, true);
    return () => {
      document.removeEventListener('submit', onSubmit, true);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onPerson);
      window.removeEventListener('touchmove', onPerson);
      window.removeEventListener('keydown', onPerson, true);
      stop();
    };
  }, []);
  return null;
}

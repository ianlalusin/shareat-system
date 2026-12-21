/**
 * T-234 slice 1 — the shell's icon set.
 *
 * ⛔ **Hand-drawn for this project, not copied from Heroicons.** The original spec called for
 * pasting Heroicons outline paths verbatim (MIT); we could not verify exact path fidelity against
 * the real library without a network fetch, and reconstructing bezier path data from memory is
 * exactly how a false "MIT, pasted" provenance claim ships looking right by accident. The
 * orchestrator's call (2026-09-08): hand-draw instead, say so plainly, no dependency either way.
 * These are simple 24×24 stroke icons in the same visual idiom (rounded caps/joins, 1.5 stroke) —
 * original artwork, not a derivative of any icon library's path data.
 */
import type { SVGProps } from 'react';
import { ShareatIcon } from '../ui/ShareatIcon';

type IconProps = SVGProps<SVGSVGElement>;

function IconBase({ children, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      // ⭐ Review round 2 nit: explicit intrinsic size, not just `viewBox`. Every caller sizes these
      // with a Tailwind class (`h-4 w-4` etc.), which still wins visually, but a bare `<svg>` with
      // no `width`/`height` renders at the browser's 300×150 default for one paint before CSS
      // applies — these two attributes are what CSS is overriding, not a substitute for it.
      width={24}
      height={24}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

/** ☰ — opens the phone drawer. */
export function MenuIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5" />
    </IconBase>
  );
}

/** Closes the drawer, or a scrim/dialog. */
export function CloseIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M6 18 18 6M6 6l12 12" />
    </IconBase>
  );
}

/** A group heading's expand/collapse toggle — rotate via `className` for the open state. */
export function ChevronIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
    </IconBase>
  );
}

/** The rail's "expand to full sidebar" / "collapse to rail" toggle — rotate 180° for the reverse
 *  direction, the same way `ChevronIcon` does. */
export function CollapseIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <rect x="3.75" y="4.5" width="16.5" height="15" rx="2" />
      <path d="M9 4.5v15" />
      <path d="M13.75 10.5 11.5 12l2.25 1.5" />
    </IconBase>
  );
}

/** T-257/DEF-259 — the rail's icon-only sign-out button, `Sidebar.tsx`'s
 *  `shell-sidebar-collapsed-only` slot. A door frame (open on the right) with an arrow exiting
 *  through it — the standard "log out" glyph, hand-drawn in this file's own idiom rather than
 *  copied, for the same provenance reason as every other icon here. */
export function SignOutIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M13.5 4.5H6a1.5 1.5 0 0 0-1.5 1.5v12A1.5 1.5 0 0 0 6 19.5h7.5" />
      <path d="M9.75 12h11.25M17.25 8.25 21 12l-3.75 3.75" />
    </IconBase>
  );
}

/** The `GROUPS` labels in `nav.tsx`, as string keys — never a component reference. A component
 *  function cannot cross the server → client boundary as a prop (T-234 QUESTION 4 / the
 *  orchestrator's answer), so every consumer imports this map itself and looks the icon up
 *  locally, rather than receiving it pre-resolved. */
export type GroupIconKey = 'daily' | 'people' | 'inventory' | 'menu' | 'money' | 'trade' | 'reports' | 'setup';

export const GROUP_ICONS: Record<GroupIconKey, (props: IconProps) => React.JSX.Element> = {
  daily: (props) => <ShareatIcon {...props} name="today" />,
  people: (props) => <ShareatIcon {...props} name="staff" />,
  inventory: (props) => <ShareatIcon {...props} name="inventory" />,
  menu: (props) => <ShareatIcon {...props} name="menu" />,
  money: (props) => <ShareatIcon {...props} name="peso" />,
  trade: (props) => <ShareatIcon {...props} name="trade" />,
  reports: (props) => <ShareatIcon {...props} name="sales" />,
  setup: (props) => <ShareatIcon {...props} name="setup" />,
};
